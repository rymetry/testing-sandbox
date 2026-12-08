import { describe, expect, it } from 'vitest';
import {
  ROOM_ID_ERROR,
  formatApprovalStatus,
  generateRoomId,
  validateRoomSetup,
} from '../../src/pages/practice/collab';
import { PRACTICE_ROOM_ID_PATTERN } from '../../src/types';

describe('shared room helpers', () => {
  it('trims valid room setup inputs and accepts exact 4 and 64 character Room ID boundaries', () => {
    expect(validateRoomSetup('  abcd  ', '  Alice  ')).toEqual({
      ok: true,
      roomId: 'abcd',
      displayName: 'Alice',
    });

    const maxRoomId = 'A_9-'.repeat(16);
    expect(maxRoomId).toHaveLength(64);
    expect(validateRoomSetup(maxRoomId, 'Bob')).toEqual({
      ok: true,
      roomId: maxRoomId,
      displayName: 'Bob',
    });
  });

  it('rejects empty inputs, 3 and 65 character boundaries, and disallowed characters', () => {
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
