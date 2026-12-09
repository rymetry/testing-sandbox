/** Worker、Durable Object、クライアントが共有する型（src/types.ts が再エクスポートする）。 */

export interface Todo {
  id: number;
  title: string;
  done: boolean;
  createdAt: number;
}

export type Plan = 'Free' | 'Pro';

export interface Contact {
  id: number;
  firstName: string;
  lastName: string;
  username: string;
  email: string;
  age: number;
}

export type ContactInput = Omit<Contact, 'id'>;

export type ColumnId = 'todo' | 'doing' | 'done';

export const COLUMN_IDS: ColumnId[] = ['todo', 'doing', 'done'];

export const COLUMN_NAMES: Record<ColumnId, string> = { todo: 'To do', doing: 'In progress', done: 'Done' };

export interface Card {
  id: number;
  title: string;
  column: ColumnId;
  position: number;
}

export type FormId = 'inline' | 'grid' | 'basic' | 'block' | 'horizontal';

export const FORM_IDS: FormId[] = ['inline', 'grid', 'basic', 'block', 'horizontal'];

export type FormValues = Record<string, string | boolean>;

export interface FormSubmission {
  form: FormId;
  values: FormValues;
  submittedAt: number;
}

export interface UploadedFile {
  id: number;
  name: string;
  size: number;
  type: string;
  uploadedAt: number;
}

export interface Metrics {
  contactsByAgeGroup: { group: string; count: number }[];
  cardsByColumn: { column: ColumnId; name: string; count: number }[];
}

export interface RegisterInput {
  fullName: string;
  email: string;
  username: string;
  password: string;
}

export interface User {
  username: string;
  email: string;
  fullName: string;
}

export const PRACTICE_DEFAULT_DELAY_MS = 1000;
export const PRACTICE_MAX_DELAY_MS = 5000;

export interface PracticeData {
  message: string;
  items: string[];
}

export interface PracticeFlakySuccess {
  message: string;
  attempt: number;
}

export interface PracticeFlakyError {
  error: string;
  attempt: number;
}

export interface PracticeDelayResponse {
  delayMs: number;
  message: string;
}

export interface PracticeEmailConfig {
  configured: boolean;
}

export interface PracticeEmailSendResponse {
  sent: true;
  email: string;
}

export interface PracticeEmailVerifyResponse {
  verified: true;
  email: string;
}

export const PRACTICE_ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
export const PRACTICE_ROOM_MAX_MESSAGES = 50;
export const PRACTICE_ROOM_MAX_AUTHOR_LENGTH = 64;
export const PRACTICE_ROOM_MAX_MESSAGE_LENGTH = 500;

export function exceedsCodePointLimit(value: string, maxCodePoints: number): boolean {
  let count = 0;
  for (const _ of value) {
    count += 1;
    if (count > maxCodePoints) return true;
  }
  return false;
}

export type PracticeRoomApprovalState = 'idle' | 'pending' | 'approved';
export type PracticeRoomApprovalAction = 'request' | 'approve';

export interface PracticeRoomApproval {
  state: PracticeRoomApprovalState;
  requester: string | null;
  approver: string | null;
  canApprove: boolean;
}

export interface PracticeRoomMessage {
  id: number;
  author: string;
  text: string;
  createdAt: number;
}

export interface PracticeRoomState {
  roomId: string;
  approval: PracticeRoomApproval;
  messages: PracticeRoomMessage[];
}
