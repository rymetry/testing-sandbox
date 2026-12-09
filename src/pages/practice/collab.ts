import {
  exceedsCodePointLimit,
  PRACTICE_ROOM_ID_PATTERN,
  PRACTICE_ROOM_MAX_AUTHOR_LENGTH,
  PRACTICE_ROOM_MAX_MESSAGE_LENGTH,
  type PracticeRoomApproval,
} from '../../types';

export const ROOM_ID_ERROR = 'Room ID must be 4-64 characters using letters, numbers, - or _';
export const DISPLAY_NAME_MAX_LENGTH_ERROR = `Display name must be ${PRACTICE_ROOM_MAX_AUTHOR_LENGTH} characters or fewer`;
export const MESSAGE_MAX_LENGTH_ERROR = `Message must be ${PRACTICE_ROOM_MAX_MESSAGE_LENGTH} characters or fewer`;

export type ValidatedDisplayName =
  | { ok: true; displayName: string }
  | { ok: false; error: string };

export type ValidatedRoomSetup =
  | { ok: true; roomId: string; displayName: string }
  | { ok: false; error: string };

export type ValidatedRoomMessage =
  | { ok: true; author: string; text: string }
  | { ok: false; error: string };

export function generateRoomId(): string {
  return `room-${crypto.randomUUID().slice(0, 8)}`;
}

export function validateDisplayName(rawDisplayName: string): ValidatedDisplayName {
  const displayName = rawDisplayName.trim();
  if (!displayName) {
    return { ok: false, error: 'Display name is required' };
  }
  if (exceedsCodePointLimit(displayName, PRACTICE_ROOM_MAX_AUTHOR_LENGTH)) {
    return { ok: false, error: DISPLAY_NAME_MAX_LENGTH_ERROR };
  }
  return { ok: true, displayName };
}

export function validateRoomSetup(rawRoomId: string, rawDisplayName: string): ValidatedRoomSetup {
  const roomId = rawRoomId.trim();
  if (!roomId) {
    return { ok: false, error: 'Room ID is required' };
  }
  if (!PRACTICE_ROOM_ID_PATTERN.test(roomId)) {
    return { ok: false, error: ROOM_ID_ERROR };
  }
  const validatedName = validateDisplayName(rawDisplayName);
  if (!validatedName.ok) {
    return validatedName;
  }
  return { ok: true, roomId, displayName: validatedName.displayName };
}

export function validateRoomMessage(rawDisplayName: string, rawMessage: string): ValidatedRoomMessage {
  const validatedName = validateDisplayName(rawDisplayName);
  if (!validatedName.ok) {
    return validatedName;
  }
  const text = rawMessage.trim();
  if (!text) {
    return { ok: false, error: 'Message is required' };
  }
  if (exceedsCodePointLimit(text, PRACTICE_ROOM_MAX_MESSAGE_LENGTH)) {
    return { ok: false, error: MESSAGE_MAX_LENGTH_ERROR };
  }
  return { ok: true, author: validatedName.displayName, text };
}

export function formatApprovalStatus(approval: PracticeRoomApproval): string {
  if (approval.state === 'pending') {
    return `Pending approval from ${approval.requester ?? ''}`;
  }
  if (approval.state === 'approved') {
    return `Approved by ${approval.approver ?? ''}`;
  }
  return 'No request yet';
}
