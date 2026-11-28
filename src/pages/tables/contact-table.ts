import type { Contact } from '../../types';

export type Key = keyof Contact;

export interface SortState {
  key: Key;
  direction: 'ascending' | 'descending';
}

export const COLUMNS: { key: Key; label: string; numeric?: boolean }[] = [
  { key: 'id', label: 'ID', numeric: true },
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'username', label: 'Username' },
  { key: 'email', label: 'Email' },
  { key: 'age', label: 'Age', numeric: true },
];

export function computeVisibleContacts(
  contacts: Contact[],
  filters: Partial<Record<Key, string>>,
  sort: SortState | null,
): Contact[] {
  let rows = contacts.filter((contact) =>
    COLUMNS.every((column) => {
      const wanted = (filters[column.key] ?? '').toLowerCase();
      return !wanted || String(contact[column.key]).toLowerCase().includes(wanted);
    }),
  );
  if (sort) {
    const { key, direction } = sort;
    const sign = direction === 'ascending' ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      const left = a[key];
      const right = b[key];
      if (typeof left === 'number' && typeof right === 'number') return (left - right) * sign;
      return String(left).localeCompare(String(right)) * sign;
    });
  }
  return rows;
}
