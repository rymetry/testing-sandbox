import { describe, expect, it } from 'vitest';
import { SEED_CONTACTS, SEED_USERS } from '../../worker/seed';
import { baseUrl, client, expectJson } from './client';

const alice = SEED_USERS.alice!;

async function requestToken(api: ReturnType<typeof client>): Promise<string> {
  const response = await api('POST', '/api/password/request', { email: alice.email });
  expect(response.status).toBe(200);
  return ((await response.json()) as { token: string }).token;
}

describe('POST /api/reset', () => {
  it('returns the session to its initial state and keeps the todo id sequence', async () => {
    const api = client();
    const todo = (await (await api('POST', '/api/todos', { title: 'Before reset' })).json()) as { id: number };
    expect((await api('POST', '/api/board/cards', { title: 'Extra card' })).status).toBe(201);
    expect((await api('PATCH', '/api/board/cards/1', { column: 'done' })).status).toBe(200);
    const registered = { fullName: 'Bob Builder', email: 'bob@example.com', username: 'bob', password: 'secret-pass' };
    expect((await api('POST', '/api/register', registered)).status).toBe(201);
    const [usedToken, unusedToken] = [await requestToken(api), await requestToken(api)];
    expect((await api('POST', '/api/password/reset', { token: usedToken, password: 'new-password' })).status).toBe(200);
    expect((await api('POST', '/api/login', { username: 'alice', password: 'new-password' })).status).toBe(200);
    expect((await api('POST', '/api/billing/upgrade')).status).toBe(200);

    const response = await api('POST', '/api/reset');
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');

    await expectJson(await api('GET', '/api/todos'), 200, []);
    await expectJson(await api('GET', '/api/me'), 200, { username: null });
    const cards = ((await (await api('GET', '/api/board')).json()) as { cards: { id: number; column: string }[] }).cards;
    expect(cards.map((card) => [card.id, card.column])).toEqual([
      [1, 'todo'],
      [2, 'todo'],
      [3, 'todo'],
      [4, 'doing'],
      [5, 'doing'],
      [6, 'done'],
    ]);
    await expectJson(await api('POST', '/api/login', { username: 'bob', password: 'secret-pass' }), 401, {
      error: 'Invalid username or password',
    });
    await expectJson(await api('POST', '/api/password/reset', { token: unusedToken, password: 'other-password' }), 400, {
      error: 'Invalid or expired token',
    });
    await expectJson(await api('POST', '/api/login', { username: 'alice', password: alice.password }), 200, {
      username: 'alice',
    });
    await expectJson(await api('GET', '/api/billing'), 200, { plan: 'Free' });
    await expectJson(await api('POST', '/api/todos', { title: 'After reset' }), 201, {
      id: todo.id + 1,
      title: 'After reset',
      done: false,
      createdAt: expect.any(Number),
    });
  });

  it('reseeds the contacts and clears saved form submissions and uploaded files', async () => {
    const sid = crypto.randomUUID();
    const api = client(sid);
    expect((await api('DELETE', '/api/contacts/1')).status).toBe(204);
    expect((await api('POST', '/api/forms/inline', { values: { name: 'Ada', remember: true } })).status).toBe(201);
    const upload = new FormData();
    upload.append('file', new Blob(['hello'], { type: 'text/plain' }), 'notes.txt');
    const uploaded = await fetch(new URL('/api/files', baseUrl), { method: 'POST', headers: { 'X-Session-Id': sid }, body: upload });
    expect(uploaded.status).toBe(201);
    expect(((await (await api('GET', '/api/contacts')).json()) as unknown[]).length).toBe(SEED_CONTACTS.length - 1);
    expect(((await (await api('GET', '/api/forms')).json()) as unknown[]).length).toBe(1);
    expect(((await (await api('GET', '/api/files')).json()) as unknown[]).length).toBe(1);

    expect((await api('POST', '/api/reset')).status).toBe(204);

    await expectJson(
      await api('GET', '/api/contacts'),
      200,
      SEED_CONTACTS.map((contact, index) => ({ id: index + 1, ...contact })),
    );
    await expectJson(await api('GET', '/api/forms'), 200, []);
    await expectJson(await api('GET', '/api/files'), 200, []);
  });

  it('resets only the calling session', async () => {
    const caller = client();
    const other = client();
    await caller('POST', '/api/todos', { title: 'Caller todo' });
    await other('POST', '/api/todos', { title: 'Other todo' });

    expect((await caller('POST', '/api/reset')).status).toBe(204);
    await expectJson(await caller('GET', '/api/todos'), 200, []);
    const todos = (await (await other('GET', '/api/todos')).json()) as { title: string }[];
    expect(todos.map((todo) => todo.title)).toEqual(['Other todo']);
  });
});

describe('practice endpoints', () => {
  it('fails the first flaky request, recovers on retry, and fails again after a reset', async () => {
    const api = client();
    await expectJson(await api('GET', '/api/practice/flaky'), 500, {
      error: 'Temporary server error. Please retry.',
      attempt: 1,
    });
    await expectJson(await api('GET', '/api/practice/flaky'), 200, { message: 'Recovered on retry', attempt: 2 });
    await expectJson(await api('GET', '/api/practice/flaky'), 200, { message: 'Recovered on retry', attempt: 3 });

    expect((await api('POST', '/api/reset')).status).toBe(204);
    await expectJson(await api('GET', '/api/practice/flaky'), 500, {
      error: 'Temporary server error. Please retry.',
      attempt: 1,
    });
  });

  it('responds at once to a delay of 0 ms', async () => {
    await expectJson(await client()('GET', '/api/practice/delay?ms=0'), 200, {
      delayMs: 0,
      message: 'Responded after 0ms',
    });
  });
});
