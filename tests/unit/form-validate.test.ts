import { describe, expect, it } from 'vitest';
import { validate } from '../../src/pages/forms/LayoutsPage';

type Layout = Parameters<typeof validate>[0];

const signUp: Layout = {
  id: 'block',
  title: 'Sign up',
  className: '',
  submit: 'Submit',
  fields: [
    { key: 'name', label: 'Name', kind: 'text', required: true },
    { key: 'email', label: 'Email', kind: 'email', required: true },
    { key: 'password', label: 'Password', kind: 'password', required: true },
    { key: 'remember', label: 'Remember me', kind: 'checkbox' },
  ],
};

const optional: Layout = {
  id: 'basic',
  title: 'Optional',
  className: '',
  submit: 'Submit',
  fields: [
    { key: 'email', label: 'Email', kind: 'email' },
    { key: 'password', label: 'Password', kind: 'password' },
  ],
};

describe('validate', () => {
  it.each([
    ['Name is required', { name: '', email: '', password: '' }],
    ['Email is required', { name: 'Ada', email: '', password: '' }],
    ['Email must contain @', { name: 'Ada', email: 'ada.example.com', password: '' }],
    ['Password is required', { name: 'Ada', email: 'ada@example.com', password: '' }],
    ['Password must be at least 8 characters', { name: 'Ada', email: 'ada@example.com', password: '1234567' }],
  ])('reports "%s" while it is the first problem in field order', (expected, values) => {
    expect(validate(signUp, { ...values, remember: false })).toBe(expected);
  });

  it('accepts a password of exactly 8 characters and an email that has @', () => {
    expect(validate(signUp, { name: 'Ada', email: 'a@', password: '12345678', remember: true })).toBeNull();
  });

  it('skips the format checks for empty optional fields', () => {
    expect(validate(optional, { email: '', password: '' })).toBeNull();
  });

  it('still checks the format of filled optional fields', () => {
    expect(validate(optional, { email: 'ada', password: '' })).toBe('Email must contain @');
    expect(validate(optional, { email: '', password: 'short' })).toBe('Password must be at least 8 characters');
  });
});
