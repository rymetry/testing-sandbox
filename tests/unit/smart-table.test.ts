import { describe, expect, it } from 'vitest';
import { computeVisibleContacts } from '../../src/pages/tables/SmartTablePage';
import type { Contact } from '../../src/types';

const contacts: Contact[] = [
  { id: 1, firstName: 'Carol', lastName: 'Smith', username: 'csmith', email: 'carol@example.com', age: 9 },
  { id: 2, firstName: 'alice', lastName: 'Jones', username: 'ajones', email: 'alice@example.org', age: 100 },
  { id: 3, firstName: 'Bob', lastName: 'Smithers', username: 'bob', email: 'bob@example.net', age: 10 },
];

const ids = (rows: Contact[]): number[] => rows.map((row) => row.id);

describe('computeVisibleContacts', () => {
  it('returns every contact in the original order without filters or sort', () => {
    expect(ids(computeVisibleContacts(contacts, {}, null))).toEqual([1, 2, 3]);
  });

  it('keeps only contacts that contain every filter, ignoring case', () => {
    expect(ids(computeVisibleContacts(contacts, { lastName: 'SMITH' }, null))).toEqual([1, 3]);
    expect(ids(computeVisibleContacts(contacts, { lastName: 'SMITH', email: 'Example.COM' }, null))).toEqual([1]);
  });

  it('matches numeric columns by their digits', () => {
    expect(ids(computeVisibleContacts(contacts, { age: '10' }, null))).toEqual([2, 3]);
  });

  it('sorts numbers numerically in both directions', () => {
    expect(ids(computeVisibleContacts(contacts, {}, { key: 'age', direction: 'ascending' }))).toEqual([1, 3, 2]);
    expect(ids(computeVisibleContacts(contacts, {}, { key: 'age', direction: 'descending' }))).toEqual([2, 3, 1]);
  });

  it('sorts text by locale, not by code point, in both directions', () => {
    expect(ids(computeVisibleContacts(contacts, {}, { key: 'firstName', direction: 'ascending' }))).toEqual([2, 3, 1]);
    expect(ids(computeVisibleContacts(contacts, {}, { key: 'firstName', direction: 'descending' }))).toEqual([1, 3, 2]);
  });

  it('sorts only the contacts left by the filters', () => {
    const rows = computeVisibleContacts(contacts, { lastName: 'smith' }, { key: 'age', direction: 'descending' });
    expect(ids(rows)).toEqual([3, 1]);
  });
});
