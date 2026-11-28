import { describe, expect, it } from 'vitest';
import { SEED_USERS } from '../../worker/seed';
import { client, expectJson } from './client';

const alice = { username: 'alice', ...SEED_USERS.alice! };

async function currentUser(api: ReturnType<typeof client>): Promise<unknown> {
  const response = await api('GET', '/api/me');
  expect(response.status).toBe(200);
  return ((await response.json()) as { username: unknown }).username;
}

function registration(username: string, overrides: { email?: string; password?: string } = {}) {
  return { fullName: 'Bob Builder', email: `${username}@example.com`, username, password: 'secret-pass', ...overrides };
}

describe('sign-in', () => {
  it('rejects a wrong password, then signs in, reports the user, and signs out', async () => {
    const api = client();
    await expectJson(
      await api('POST', '/api/login', { username: alice.username, password: `${alice.password}x` }),
      401,
      { error: 'Invalid username or password' },
    );
    expect(await currentUser(api)).toBeNull();

    await expectJson(await api('POST', '/api/login', { username: alice.username, password: alice.password }), 200, {
      username: 'alice',
    });
    expect(await currentUser(api)).toBe('alice');

    const logout = await api('POST', '/api/logout');
    expect(logout.status).toBe(204);
    expect(await currentUser(api)).toBeNull();
  });

  it('rejects an unknown username with the same 401', async () => {
    const api = client();
    await expectJson(await api('POST', '/api/login', { username: 'mallory', password: alice.password }), 401, {
      error: 'Invalid username or password',
    });
    expect(await currentUser(api)).toBeNull();
  });
});

describe('POST /api/register', () => {
  it.each([3, 20])('accepts a %i-character username, signs in, and lets the account sign in again', async (length) => {
    const api = client();
    const username = 'u'.repeat(length);
    await expectJson(await api('POST', '/api/register', registration(username)), 201, { username });
    expect(await currentUser(api)).toBe(username);

    await api('POST', '/api/logout');
    await expectJson(await api('POST', '/api/login', { username, password: 'secret-pass' }), 200, { username });
  });

  it.each([2, 21])('rejects a %i-character username with 400 and stays signed out', async (length) => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('u'.repeat(length))), 400, {
      error: 'Username must be 3-20 characters: a-z, 0-9, _',
    });
    expect(await currentUser(api)).toBeNull();
  });

  it('accepts digits and underscores in the username', async () => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('bob_42')), 201, { username: 'bob_42' });
  });

  it.each([
    ['an empty full name', { ...registration('bob'), fullName: '' }, 'Full name is required'],
    ['an email without @', registration('bob', { email: 'bob.example.com' }), 'Email must contain @'],
    ['an uppercase letter in the username', registration('Bob'), 'Username must be 3-20 characters: a-z, 0-9, _'],
    ['a hyphen in the username', registration('bob-b'), 'Username must be 3-20 characters: a-z, 0-9, _'],
  ])('rejects %s with 400 and stays signed out', async (_label, body, error) => {
    const api = client();
    await expectJson(await api('POST', '/api/register', body), 400, { error });
    expect(await currentUser(api)).toBeNull();
  });

  it('accepts an 8-character password', async () => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('bob', { password: '8chars!!' })), 201, {
      username: 'bob',
    });
  });

  it('rejects a 7-character password with 400 and stays signed out', async () => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('bob', { password: '7chars!' })), 400, {
      error: 'Password must be at least 8 characters',
    });
    expect(await currentUser(api)).toBeNull();
  });

  it.each([
    ['the seed username', registration('alice', { email: 'other@example.com' }), 'Username is already taken'],
    ['a registered username', registration('bob', { email: 'other@example.com' }), 'Username is already taken'],
    ['the seed email', registration('carol', { email: alice.email }), 'Email is already taken'],
    ['a registered email', registration('carol', { email: 'bob@example.com' }), 'Email is already taken'],
  ])('rejects %s with 409', async (_label, body, error) => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('bob')), 201, { username: 'bob' });
    await api('POST', '/api/logout');

    await expectJson(await api('POST', '/api/register', body), 409, { error });
    expect(await currentUser(api)).toBeNull();
  });

  it('keeps a registered account inside its own session', async () => {
    const api = client();
    await expectJson(await api('POST', '/api/register', registration('bob')), 201, { username: 'bob' });
    await expectJson(await client()('POST', '/api/login', { username: 'bob', password: 'secret-pass' }), 401, {
      error: 'Invalid username or password',
    });
  });
});

describe('password reset', () => {
  it('accepts only the new password afterwards and spends the token once', async () => {
    const api = client();
    const requested = await api('POST', '/api/password/request', { email: alice.email });
    expect(requested.status).toBe(200);
    const { token } = (await requested.json()) as { token: string };
    expect(token).toEqual(expect.any(String));

    await expectJson(await api('POST', '/api/password/reset', { token, password: 'new-password' }), 200, {
      username: 'alice',
    });
    await expectJson(await api('POST', '/api/login', { username: 'alice', password: alice.password }), 401, {
      error: 'Invalid username or password',
    });
    await expectJson(await api('POST', '/api/login', { username: 'alice', password: 'new-password' }), 200, {
      username: 'alice',
    });

    await expectJson(await api('POST', '/api/password/reset', { token, password: 'third-password' }), 400, {
      error: 'Invalid or expired token',
    });
    await api('POST', '/api/logout');
    await expectJson(await api('POST', '/api/login', { username: 'alice', password: 'third-password' }), 401, {
      error: 'Invalid username or password',
    });
  });

  it('rejects a 7-character new password with 400 and keeps the old password', async () => {
    const api = client();
    const requested = await api('POST', '/api/password/request', { email: alice.email });
    const { token } = (await requested.json()) as { token: string };

    await expectJson(await api('POST', '/api/password/reset', { token, password: '7chars!' }), 400, {
      error: 'Password must be at least 8 characters',
    });
    await expectJson(await api('POST', '/api/login', { username: 'alice', password: alice.password }), 200, {
      username: 'alice',
    });
  });
});
