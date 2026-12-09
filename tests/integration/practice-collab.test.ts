import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  PRACTICE_ROOM_MAX_AUTHOR_LENGTH,
  PRACTICE_ROOM_MAX_MESSAGE_LENGTH,
  PRACTICE_ROOM_MAX_MESSAGES,
  type PracticeRoomState,
} from '../../worker/types';
import { client, expectJson } from './client';

const ROOM_ID_ERROR = 'Room ID must be 4-64 characters using letters, numbers, - or _';
const DISPLAY_NAME_MAX_LENGTH_ERROR = `Display name must be ${PRACTICE_ROOM_MAX_AUTHOR_LENGTH} characters or fewer`;
const MESSAGE_MAX_LENGTH_ERROR = `Message must be ${PRACTICE_ROOM_MAX_MESSAGE_LENGTH} characters or fewer`;

describe('practice shared room endpoints', () => {
  it('enforces Room ID length and character boundaries and 405 method guards across room routes', async () => {
    const api = client();

    for (const invalid of ['abc', 'r'.repeat(65), 'bad%20id', 'room:1']) {
      await expectJson(await api('GET', `/api/practice/rooms/${invalid}`), 400, { error: ROOM_ID_ERROR });
      await expectJson(
        await api('POST', `/api/practice/rooms/${invalid}/messages`, { author: 'Alice', text: 'hi' }),
        400,
        { error: ROOM_ID_ERROR },
      );
      await expectJson(
        await api('POST', `/api/practice/rooms/${invalid}/approval`, { action: 'request', actor: 'Alice' }),
        400,
        { error: ROOM_ID_ERROR },
      );
    }

    const minId = `r${randomUUID().replace(/-/g, '').slice(0, 3)}`;
    const maxId = `r${randomUUID().replace(/-/g, '')}${'x'.repeat(31)}`;
    expect(minId).toHaveLength(4);
    expect(maxId).toHaveLength(64);

    for (const valid of [minId, maxId]) {
      await expectJson(await api('GET', `/api/practice/rooms/${valid}`), 200, {
        roomId: valid,
        approval: { state: 'idle', requester: null, approver: null, canApprove: false },
        messages: [],
      });
    }

    const postRoom = await api('POST', `/api/practice/rooms/${minId}`, {});
    expect(postRoom.status).toBe(405);
    expect(postRoom.headers.get('Allow')).toBe('GET');

    const getMessages = await api('GET', `/api/practice/rooms/${minId}/messages`);
    expect(getMessages.status).toBe(405);
    expect(getMessages.headers.get('Allow')).toBe('POST');

    const getApproval = await api('GET', `/api/practice/rooms/${minId}/approval`);
    expect(getApproval.status).toBe(405);
    expect(getApproval.headers.get('Allow')).toBe('POST');
  });

  it('prevents self-approval by session ID regardless of display name, allows same-name approval from another session, and never exposes sid', async () => {
    const sidA = `sessionA_${randomUUID().slice(0, 12)}`;
    const sidB = `sessionB_${randomUUID().slice(0, 12)}`;
    const sessionA = client(sidA);
    const sessionB = client(sidB);
    const roomId = `room-${randomUUID().slice(0, 8)}`;

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'approve', actor: 'Alice' }),
      409,
      { error: 'No pending approval request' },
    );

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'invalid', actor: 'Alice' }),
      400,
      { error: 'action must be "request" or "approve"' },
    );

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'request', actor: '   ' }),
      400,
      { error: 'Display name is required' },
    );

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'request',
        actor: 'A'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'request',
        actor: '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );
    await expectJson(await sessionA('GET', `/api/practice/rooms/${roomId}`), 200, {
      roomId,
      approval: { state: 'idle', requester: null, approver: null, canApprove: false },
      messages: [],
    });

    const emojiActor = '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'request',
        actor: emojiActor,
      }),
      200,
      {
        state: 'pending',
        requester: emojiActor,
        approver: null,
        canApprove: false,
      },
    );
    await expectJson(
      await sessionB('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'approve',
        actor: emojiActor,
      }),
      200,
      {
        state: 'approved',
        requester: emojiActor,
        approver: emojiActor,
        canApprove: false,
      },
    );

    const requestRes = await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, {
      action: 'request',
      actor: '  Alice  ',
    });
    const requestRaw = await requestRes.clone().text();
    expect(requestRaw).not.toContain(sidA);
    expect(requestRaw).not.toContain('requesterSid');
    await expectJson(requestRes, 200, {
      state: 'pending',
      requester: 'Alice',
      approver: null,
      canApprove: false,
    });

    const viewARes = await sessionA('GET', `/api/practice/rooms/${roomId}`);
    const viewARaw = await viewARes.clone().text();
    expect(viewARaw).not.toContain(sidA);
    expect(viewARaw).not.toContain('requesterSid');
    await expectJson(viewARes, 200, {
      roomId,
      approval: { state: 'pending', requester: 'Alice', approver: null, canApprove: false },
      messages: [],
    });

    const viewBRes = await sessionB('GET', `/api/practice/rooms/${roomId}`);
    const viewBRaw = await viewBRes.clone().text();
    expect(viewBRaw).not.toContain(sidA);
    expect(viewBRaw).not.toContain(sidB);
    await expectJson(viewBRes, 200, {
      roomId,
      approval: { state: 'pending', requester: 'Alice', approver: null, canApprove: true },
      messages: [],
    });

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'approve', actor: 'Mallory' }),
      400,
      { error: 'Approver must be a different session' },
    );

    await expectJson(
      await sessionB('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'approve',
        actor: 'B'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );
    await expectJson(
      await sessionB('POST', `/api/practice/rooms/${roomId}/approval`, {
        action: 'approve',
        actor: '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );

    await expectJson(
      await sessionB('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'approve', actor: 'Alice' }),
      200,
      {
        state: 'approved',
        requester: 'Alice',
        approver: 'Alice',
        canApprove: false,
      },
    );

    await expectJson(
      await sessionB('POST', `/api/practice/rooms/${roomId}/approval`, { action: 'approve', actor: 'Bob' }),
      409,
      { error: 'No pending approval request' },
    );

    await expectJson(await sessionA('GET', `/api/practice/rooms/${roomId}`), 200, {
      roomId,
      approval: { state: 'approved', requester: 'Alice', approver: 'Alice', canApprove: false },
      messages: [],
    });
  });

  it('enforces display name and message length limits, isolates rooms, and reads back 50 max-length messages', async () => {
    const sessionA = client();
    const sessionB = client();
    const roomId = `chat-${randomUUID().slice(0, 8)}`;
    const otherRoomId = `chat-${randomUUID().slice(0, 8)}`;

    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, { author: '   ', text: 'hello' }),
      400,
      { error: 'Display name is required' },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, {
        author: 'A'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
        text: 'hello',
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, {
        author: '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1),
        text: 'hello',
      }),
      400,
      { error: DISPLAY_NAME_MAX_LENGTH_ERROR },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, { author: 'Alice', text: '   ' }),
      400,
      { error: 'Message is required' },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, {
        author: 'Alice',
        text: 'M'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH + 1),
      }),
      400,
      { error: MESSAGE_MAX_LENGTH_ERROR },
    );
    await expectJson(
      await sessionA('POST', `/api/practice/rooms/${roomId}/messages`, {
        author: 'Alice',
        text: '😀'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH + 1),
      }),
      400,
      { error: MESSAGE_MAX_LENGTH_ERROR },
    );

    await expectJson(await sessionA('GET', `/api/practice/rooms/${roomId}`), 200, {
      roomId,
      approval: { state: 'idle', requester: null, approver: null, canApprove: false },
      messages: [],
    });

    const emojiRoomId = `emoji-${randomUUID().slice(0, 8)}`;
    const maxEmojiAuthor = '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    const maxEmojiText = '😀'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH);
    const emojiCreateRes = await sessionA('POST', `/api/practice/rooms/${emojiRoomId}/messages`, {
      author: maxEmojiAuthor,
      text: maxEmojiText,
    });
    expect(emojiCreateRes.status).toBe(201);
    const emojiRoomRes = await sessionB('GET', `/api/practice/rooms/${emojiRoomId}`);
    expect(emojiRoomRes.status).toBe(200);
    const emojiRoom = (await emojiRoomRes.json()) as PracticeRoomState;
    expect(emojiRoom.messages).toHaveLength(1);
    expect(emojiRoom.messages[0]).toMatchObject({
      id: 1,
      author: maxEmojiAuthor,
      text: maxEmojiText,
    });

    const maxAuthorA = `A${'a'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH - 1)}`;
    const maxAuthorB = `B${'b'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH - 1)}`;
    const totalSent = PRACTICE_ROOM_MAX_MESSAGES + 2;
    for (let index = 1; index <= totalSent; index += 1) {
      const sender = index % 2 === 1 ? sessionA : sessionB;
      const author = index % 2 === 1 ? maxAuthorA : maxAuthorB;
      const prefix = `msg-${String(index).padStart(2, '0')}-`;
      const text = `${prefix}${'x'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH - prefix.length)}`;
      expect(author).toHaveLength(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
      expect(text).toHaveLength(PRACTICE_ROOM_MAX_MESSAGE_LENGTH);

      const response = await sender('POST', `/api/practice/rooms/${roomId}/messages`, {
        author: `  ${author}  `,
        text: `  ${text}  `,
      });
      expect(response.status).toBe(201);
      const created = (await response.json()) as { id: number; author: string; text: string; createdAt: number };
      expect(created.id).toBe(index);
      expect(created.author).toBe(author);
      expect(created.text).toBe(text);
      expect(typeof created.createdAt).toBe('number');
    }

    const roomRes = await sessionB('GET', `/api/practice/rooms/${roomId}`);
    expect(roomRes.status).toBe(200);
    const room = (await roomRes.json()) as PracticeRoomState;
    expect(room.messages).toHaveLength(PRACTICE_ROOM_MAX_MESSAGES);
    expect(room.messages.map((item) => item.id)).toEqual(
      Array.from({ length: PRACTICE_ROOM_MAX_MESSAGES }, (_, idx) => idx + 3),
    );
    expect(room.messages.every((item) => item.author.length === PRACTICE_ROOM_MAX_AUTHOR_LENGTH)).toBe(true);
    expect(room.messages.every((item) => item.text.length === PRACTICE_ROOM_MAX_MESSAGE_LENGTH)).toBe(true);

    await expectJson(await sessionA('GET', `/api/practice/rooms/${otherRoomId}`), 200, {
      roomId: otherRoomId,
      approval: { state: 'idle', requester: null, approver: null, canApprove: false },
      messages: [],
    });
  });
});
