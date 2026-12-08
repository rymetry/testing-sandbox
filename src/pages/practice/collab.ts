import { PRACTICE_ROOM_ID_PATTERN, type PracticeRoomApproval } from '../../types';

export const ROOM_ID_ERROR = 'Room ID must be 4-64 characters using letters, numbers, - or _';

export type ValidatedRoomSetup =
  | { ok: true; roomId: string; displayName: string }
  | { ok: false; error: string };

export function generateRoomId(): string {
  return `room-${crypto.randomUUID().slice(0, 8)}`;
}

export function validateRoomSetup(rawRoomId: string, rawDisplayName: string): ValidatedRoomSetup {
  const roomId = rawRoomId.trim();
  if (!roomId) {
    return { ok: false, error: 'Room ID is required' };
  }
  if (!PRACTICE_ROOM_ID_PATTERN.test(roomId)) {
    return { ok: false, error: ROOM_ID_ERROR };
  }
  const displayName = rawDisplayName.trim();
  if (!displayName) {
    return { ok: false, error: 'Display name is required' };
  }
  return { ok: true, roomId, displayName };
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
