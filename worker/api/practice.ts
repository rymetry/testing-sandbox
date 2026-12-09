import { deliverVerificationEmail, isEmailDeliveryConfigured } from '../email';
import {
  exceedsCodePointLimit,
  PRACTICE_DEFAULT_DELAY_MS,
  PRACTICE_MAX_DELAY_MS,
  PRACTICE_ROOM_ID_PATTERN,
  PRACTICE_ROOM_MAX_AUTHOR_LENGTH,
  PRACTICE_ROOM_MAX_MESSAGE_LENGTH,
  type PracticeData,
  type PracticeDelayResponse,
  type PracticeEmailConfig,
  type PracticeEmailSendResponse,
  type PracticeEmailVerifyResponse,
  type PracticeFlakyError,
  type PracticeFlakySuccess,
  type PracticeRoomApproval,
  type PracticeRoomMessage,
  type PracticeRoomState,
} from '../types';
import { type ApiHandler, badRequest, json, methodNotAllowed, readJson, str } from './http';

const DELAY_MS_ERROR = `ms must be an integer between 0 and ${PRACTICE_MAX_DELAY_MS}`;
const ROOM_ID_ERROR = 'Room ID must be 4-64 characters using letters, numbers, - or _';
const DISPLAY_NAME_MAX_LENGTH_ERROR = `Display name must be ${PRACTICE_ROOM_MAX_AUTHOR_LENGTH} characters or fewer`;
const MESSAGE_MAX_LENGTH_ERROR = `Message must be ${PRACTICE_ROOM_MAX_MESSAGE_LENGTH} characters or fewer`;

function parseDelayMs(url: URL): number | null {
  const values = url.searchParams.getAll('ms');
  if (values.length === 0) return PRACTICE_DEFAULT_DELAY_MS;
  if (values.length > 1) return null;
  const raw = values[0];
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  const ms = Number(raw);
  return ms >= 0 && ms <= PRACTICE_MAX_DELAY_MS ? ms : null;
}

/** 切断時は例外にせず resolve して Worker のエラーログを抑止し、タイマーとリスナーを確実に解放する。 */
function waitForDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms === 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function generateVerificationCode(): string {
  const limit = 4_294_000_000;
  const values = new Uint32Array(1);
  do {
    crypto.getRandomValues(values);
  } while (values[0]! >= limit);
  return String(values[0]! % 1_000_000).padStart(6, '0');
}

function parseRoomId(encoded: string): string | null {
  try {
    const roomId = decodeURIComponent(encoded);
    return PRACTICE_ROOM_ID_PATTERN.test(roomId) ? roomId : null;
  } catch {
    return null;
  }
}

export const handlePractice: ApiHandler = async ({ path, method, request, env, url, session, sid }) => {
  if (path === '/api/practice/data') {
    if (method !== 'GET') return methodNotAllowed('GET');
    return json({
      message: 'Server response loaded',
      items: ['Alpha', 'Beta', 'Gamma'],
    } satisfies PracticeData);
  }

  if (path === '/api/practice/flaky') {
    if (method !== 'GET') return methodNotAllowed('GET');
    const attempt = await session.nextFlakyAttempt();
    if (attempt === 1) {
      return json(
        {
          error: 'Temporary server error. Please retry.',
          attempt: 1,
        } satisfies PracticeFlakyError,
        500,
      );
    }
    return json({
      message: 'Recovered on retry',
      attempt,
    } satisfies PracticeFlakySuccess);
  }

  if (path === '/api/practice/flaky/reset') {
    if (method !== 'POST') return methodNotAllowed('POST');
    await session.resetFlakyAttempts();
    return json({ attempts: 0 });
  }

  if (path === '/api/practice/delay') {
    if (method !== 'GET') return methodNotAllowed('GET');
    const ms = parseDelayMs(url);
    if (ms === null) return badRequest(DELAY_MS_ERROR);
    await waitForDelay(ms, request.signal);
    return json({
      delayMs: ms,
      message: `Responded after ${ms}ms`,
    } satisfies PracticeDelayResponse);
  }

  if (path === '/api/practice/email/config') {
    if (method !== 'GET') return methodNotAllowed('GET');
    return json({ configured: isEmailDeliveryConfigured(env) } satisfies PracticeEmailConfig);
  }

  if (path === '/api/practice/email/send') {
    if (method !== 'POST') return methodNotAllowed('POST');
    const body = await readJson(request);
    const email = str(body, 'email');
    if (!email.includes('@')) return badRequest('Email must contain @');
    if (!isEmailDeliveryConfigured(env)) return json({ error: 'Email service is not configured' }, 503);

    const resetEpoch = await session.getResetEpoch();
    const code = generateVerificationCode();
    const outcome = await deliverVerificationEmail(env, email, code, request.signal);
    if (outcome !== 'sent') {
      return json({ error: 'Could not send verification code' }, 502);
    }
    await session.saveEmailVerification(email, code, resetEpoch);
    return json({ sent: true, email } satisfies PracticeEmailSendResponse);
  }

  if (path === '/api/practice/email/verify') {
    if (method !== 'POST') return methodNotAllowed('POST');
    const body = await readJson(request);
    const email = str(body, 'email');
    const code = str(body, 'code');
    if (!email || !code) return badRequest('Invalid verification code');
    const verified = await session.verifyEmailCode(email, code);
    if (!verified) return badRequest('Invalid verification code');
    return json({ verified: true, email } satisfies PracticeEmailVerifyResponse);
  }

  const roomMatch = path.match(/^\/api\/practice\/rooms\/([^/]*)(?:\/(messages|approval))?$/);
  if (roomMatch) {
    const subroute = roomMatch[2];
    if (subroute === undefined) {
      if (method !== 'GET') return methodNotAllowed('GET');
      const roomId = parseRoomId(roomMatch[1] ?? '');
      if (roomId === null) return badRequest(ROOM_ID_ERROR);
      const room = env.SESSIONS.get(env.SESSIONS.idFromName(`room:${roomId}`));
      return json((await room.getRoomState(roomId, sid)) satisfies PracticeRoomState);
    }

    if (subroute === 'messages') {
      if (method !== 'POST') return methodNotAllowed('POST');
      const roomId = parseRoomId(roomMatch[1] ?? '');
      if (roomId === null) return badRequest(ROOM_ID_ERROR);
      const body = await readJson(request);
      const author = str(body, 'author');
      const text = str(body, 'text');
      if (!author) return badRequest('Display name is required');
      if (exceedsCodePointLimit(author, PRACTICE_ROOM_MAX_AUTHOR_LENGTH)) {
        return badRequest(DISPLAY_NAME_MAX_LENGTH_ERROR);
      }
      if (!text) return badRequest('Message is required');
      if (exceedsCodePointLimit(text, PRACTICE_ROOM_MAX_MESSAGE_LENGTH)) {
        return badRequest(MESSAGE_MAX_LENGTH_ERROR);
      }
      const room = env.SESSIONS.get(env.SESSIONS.idFromName(`room:${roomId}`));
      return json((await room.addRoomMessage(author, text)) satisfies PracticeRoomMessage, 201);
    }

    if (subroute === 'approval') {
      if (method !== 'POST') return methodNotAllowed('POST');
      const roomId = parseRoomId(roomMatch[1] ?? '');
      if (roomId === null) return badRequest(ROOM_ID_ERROR);
      const body = await readJson(request);
      const action = str(body, 'action');
      const actor = str(body, 'actor');
      if (action !== 'request' && action !== 'approve') {
        return badRequest('action must be "request" or "approve"');
      }
      if (!actor) return badRequest('Display name is required');
      if (exceedsCodePointLimit(actor, PRACTICE_ROOM_MAX_AUTHOR_LENGTH)) {
        return badRequest(DISPLAY_NAME_MAX_LENGTH_ERROR);
      }
      const room = env.SESSIONS.get(env.SESSIONS.idFromName(`room:${roomId}`));
      if (action === 'request') {
        return json((await room.requestRoomApproval(actor, sid)) satisfies PracticeRoomApproval);
      }
      const outcome = await room.approveRoomRequest(actor, sid);
      if (!outcome.ok) return json({ error: outcome.error }, outcome.status);
      return json(outcome.approval satisfies PracticeRoomApproval);
    }
  }

  return null;
};
