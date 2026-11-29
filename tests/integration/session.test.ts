import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { SEED_USERS } from '../../worker/seed';
import { baseUrl, client } from './client';

/** 新しく発行された cookie が 1 つだけで、docs/api-spec.md の属性を持つことを確かめ、その sid を返す。属性の順序は問わない。 */
function issuedSid(response: Response): string {
  const cookies = response.headers.getSetCookie();
  expect(cookies).toHaveLength(1);
  const [pair, ...attributes] = cookies[0]!.split('; ');
  expect(attributes.sort()).toEqual(['HttpOnly', 'Max-Age=86400', 'Path=/', 'SameSite=Lax']);
  expect(pair).toMatch(/^sid=[0-9a-f-]{36}$/);
  return pair!.slice('sid='.length);
}

/** ヘッダーと cookie を自分で組み立てて送る（client() は X-Session-Id を必ず付けるので使わない）。 */
function send(path: string, init: { method?: string; sid?: string; cookie?: string; title?: string } = {}) {
  const headers: Record<string, string> = {};
  if (init.sid !== undefined) headers['X-Session-Id'] = init.sid;
  if (init.cookie !== undefined) headers.Cookie = init.cookie;
  if (init.title !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(new URL(path, baseUrl), {
    method: init.method ?? 'GET',
    headers,
    body: init.title === undefined ? undefined : JSON.stringify({ title: init.title }),
  });
}

async function todoTitles(response: Response): Promise<string[]> {
  expect(response.status).toBe(200);
  const todos = (await response.json()) as { title: string }[];
  return todos.map((todo) => todo.title);
}

/** sid の形式（8〜64 文字の英数字・`_`・`-`）に合い、毎回違う値。 */
function sidOfLength(length: number): string {
  return crypto.randomUUID().replaceAll('-', '_').padEnd(length, 'x').slice(0, length);
}

describe('session cookie', () => {
  it('issues an HttpOnly SameSite=Lax cookie on the first request without a session', async () => {
    const response = await send('/api/me');
    expect(response.status).toBe(200);
    issuedSid(response);
  });

  it('keeps the session for requests that send the issued cookie, without issuing a new one', async () => {
    const created = await send('/api/todos', { method: 'POST', title: 'Cookie todo' });
    expect(created.status).toBe(201);
    const sid = issuedSid(created);

    const listed = await send('/api/todos', { cookie: `theme=dark; sid=${sid}` });
    expect(listed.headers.has('Set-Cookie')).toBe(false);
    expect(await todoTitles(listed)).toEqual(['Cookie todo']);
  });
});

describe('X-Session-Id', () => {
  it('takes precedence over the sid cookie', async () => {
    const headerSid = crypto.randomUUID();
    const cookieSid = crypto.randomUUID();
    await client(headerSid)('POST', '/api/todos', { title: 'Header todo' });
    await client(cookieSid)('POST', '/api/todos', { title: 'Cookie todo' });

    const response = await send('/api/todos', { sid: headerSid, cookie: `sid=${cookieSid}` });
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await todoTitles(response)).toEqual(['Header todo']);
  });

  it.each([8, 64])('accepts a %i-character sid and keeps its data', async (length) => {
    const sid = sidOfLength(length);
    await client(sid)('POST', '/api/todos', { title: `Todo for ${length}` });

    const response = await send('/api/todos', { sid });
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await todoTitles(response)).toEqual([`Todo for ${length}`]);
  });

  it.each([
    ['7 characters', sidOfLength(7)],
    ['65 characters', sidOfLength(65)],
    ['a character outside the pattern', `${sidOfLength(20)}.x`],
  ])('ignores a sid with %s and starts a new session', async (_label, sid) => {
    const created = await send('/api/todos', { method: 'POST', sid, title: 'Lost todo' });
    expect(created.status).toBe(201);
    issuedSid(created);

    const response = await send('/api/todos', { sid });
    issuedSid(response);
    expect(await todoTitles(response)).toEqual([]);
  });

  it('falls back to a valid sid cookie when the header is invalid', async () => {
    const cookieSid = crypto.randomUUID();
    await client(cookieSid)('POST', '/api/todos', { title: 'Cookie todo' });

    const response = await send('/api/todos', { sid: 'short', cookie: `sid=${cookieSid}` });
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await todoTitles(response)).toEqual(['Cookie todo']);
  });
});

describe('POST /api/session', () => {
  it('always starts a new empty session, even when the caller already has one', async () => {
    const sid = crypto.randomUUID();
    await client(sid)('POST', '/api/todos', { title: 'Existing todo' });

    const response = await send('/api/session', { method: 'POST', sid });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { sid: string };
    expect(body.sid).not.toBe(sid);
    expect(issuedSid(response)).toBe(body.sid);

    expect(await todoTitles(await send('/api/todos', { sid: body.sid }))).toEqual([]);
    expect(await todoTitles(await send('/api/todos', { sid }))).toEqual(['Existing todo']);
  });

  it('rejects other methods with 405 and Allow: POST', async () => {
    const response = await client()('GET', '/api/session');
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
    expect(await response.json()).toEqual({ error: 'Method not allowed' });
  });
});

describe('session isolation', () => {
  it('does not show one session’s todos or sign-in to another session', async () => {
    const first = client();
    const second = client();
    await first('POST', '/api/todos', { title: 'First session todo' });
    expect((await first('POST', '/api/login', { username: 'alice', password: SEED_USERS.alice!.password })).status).toBe(200);

    expect(await todoTitles(await second('GET', '/api/todos'))).toEqual([]);
    expect(await (await second('GET', '/api/me')).json()).toEqual({ username: null });
    expect(await (await first('GET', '/api/me')).json()).toEqual({ username: 'alice' });
  });
});

describe('GET /health', () => {
  it('returns ok and the package version without a session cookie', async () => {
    const response = await send('/health');
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.has('Set-Cookie')).toBe(false);
    expect(await response.json()).toEqual({ ok: true, version: pkg.version });
  });
});
