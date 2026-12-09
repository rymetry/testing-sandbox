import { describe, expect, it } from 'vitest';
import {
  DISPLAY_NAME_MAX_LENGTH_ERROR,
  MESSAGE_MAX_LENGTH_ERROR,
  ROOM_ID_ERROR,
  formatApprovalStatus,
  generateRoomId,
  validateDisplayName,
  validateRoomMessage,
  validateRoomSetup,
} from '../../src/pages/practice/collab';
import {
  PRACTICE_ROOM_ID_PATTERN,
  PRACTICE_ROOM_MAX_AUTHOR_LENGTH,
  PRACTICE_ROOM_MAX_MESSAGE_LENGTH,
} from '../../src/types';

describe('shared room helpers', () => {
  it('trims valid room setup inputs and accepts exact 4 and 64 character Room ID and Display name boundaries', () => {
    expect(validateRoomSetup('  abcd  ', '  Alice  ')).toEqual({
      ok: true,
      roomId: 'abcd',
      displayName: 'Alice',
    });

    const maxRoomId = 'A_9-'.repeat(16);
    const maxDisplayName = 'N'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    const maxEmojiDisplayName = '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    const mixedDisplayName = `${'a'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH - 1)}😀`;
    expect(maxRoomId).toHaveLength(64);
    expect(maxDisplayName).toHaveLength(64);
    expect(maxEmojiDisplayName.length).toBe(128);
    expect(validateRoomSetup(maxRoomId, `  ${maxDisplayName}  `)).toEqual({
      ok: true,
      roomId: maxRoomId,
      displayName: maxDisplayName,
    });
    expect(validateRoomSetup(maxRoomId, `  ${maxEmojiDisplayName}  `)).toEqual({
      ok: true,
      roomId: maxRoomId,
      displayName: maxEmojiDisplayName,
    });
    expect(validateDisplayName(mixedDisplayName)).toEqual({
      ok: true,
      displayName: mixedDisplayName,
    });
  });

  it('rejects empty inputs, Room ID and Display name length boundaries, and disallowed characters', () => {
    expect(validateRoomSetup('   ', 'Alice')).toEqual({
      ok: false,
      error: 'Room ID is required',
    });

    for (const invalidRoomId of ['abc', 'a'.repeat(65), 'room 1', 'room:1', 'room/1', 'room.1', 'ルーム12']) {
      expect(validateRoomSetup(invalidRoomId, 'Alice')).toEqual({
        ok: false,
        error: ROOM_ID_ERROR,
      });
    }

    expect(validateRoomSetup('room-1', '   ')).toEqual({
      ok: false,
      error: 'Display name is required',
    });

    expect(validateRoomSetup('room-1', 'N'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1))).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
    expect(validateDisplayName('N'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1))).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
    expect(validateDisplayName('😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1))).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
    expect(validateDisplayName(`${'a'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH)}😀`)).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
  });

  it('validates room message author and text at exact 64 and 500 Unicode code point boundaries', () => {
    const exactAuthor = 'A'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    const exactMessage = 'M'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH);
    expect(validateRoomMessage(` ${exactAuthor} `, ` ${exactMessage} `)).toEqual({
      ok: true,
      author: exactAuthor,
      text: exactMessage,
    });

    const emojiAuthor = '😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH);
    const emojiMessage = '😀'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH);
    expect(validateRoomMessage(` ${emojiAuthor} `, ` ${emojiMessage} `)).toEqual({
      ok: true,
      author: emojiAuthor,
      text: emojiMessage,
    });

    const mixedMessage = `${'m'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH - 1)}😀`;
    expect(validateRoomMessage('Alice', mixedMessage)).toEqual({
      ok: true,
      author: 'Alice',
      text: mixedMessage,
    });

    expect(validateRoomMessage('   ', 'hello')).toEqual({
      ok: false,
      error: 'Display name is required',
    });
    expect(validateRoomMessage('A'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1), 'hello')).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
    expect(validateRoomMessage('😀'.repeat(PRACTICE_ROOM_MAX_AUTHOR_LENGTH + 1), 'hello')).toEqual({
      ok: false,
      error: DISPLAY_NAME_MAX_LENGTH_ERROR,
    });
    expect(validateRoomMessage('Alice', '   ')).toEqual({
      ok: false,
      error: 'Message is required',
    });
    expect(validateRoomMessage('Alice', 'M'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH + 1))).toEqual({
      ok: false,
      error: MESSAGE_MAX_LENGTH_ERROR,
    });
    expect(validateRoomMessage('Alice', '😀'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH + 1))).toEqual({
      ok: false,
      error: MESSAGE_MAX_LENGTH_ERROR,
    });
    expect(validateRoomMessage('Alice', `${'m'.repeat(PRACTICE_ROOM_MAX_MESSAGE_LENGTH)}😀`)).toEqual({
      ok: false,
      error: MESSAGE_MAX_LENGTH_ERROR,
    });
  });

  it('generates distinct valid Room IDs and formats every approval state', () => {
    const first = generateRoomId();
    const second = generateRoomId();
    expect(first).toMatch(PRACTICE_ROOM_ID_PATTERN);
    expect(second).toMatch(PRACTICE_ROOM_ID_PATTERN);
    expect(first).not.toBe(second);

    expect(
      formatApprovalStatus({ state: 'idle', requester: null, approver: null, canApprove: false }),
    ).toBe('No request yet');
    expect(
      formatApprovalStatus({ state: 'pending', requester: 'Alice', approver: null, canApprove: true }),
    ).toBe('Pending approval from Alice');
    expect(
      formatApprovalStatus({ state: 'approved', requester: 'Alice', approver: 'Bob', canApprove: false }),
    ).toBe('Approved by Bob');
  });
});
