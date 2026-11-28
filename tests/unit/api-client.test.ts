import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/api';

function stubFetch(body: string | null, status: number) {
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastRequest(fetchMock: ReturnType<typeof stubFetch>): { path: unknown; init: RequestInit } {
  const [path, init = {}] = fetchMock.mock.lastCall ?? [];
  return { path, init };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api (JSON endpoints)', () => {
  it('returns data null for an empty body', async () => {
    const fetchMock = stubFetch(null, 204);
    await expect(api.todos.remove(7)).resolves.toEqual({ status: 204, data: null });
    expect(lastRequest(fetchMock)).toMatchObject({ path: '/api/todos/7', init: { method: 'DELETE' } });
  });

  it('resolves an HTTP error with its status and body instead of throwing', async () => {
    stubFetch('{"error":"Not signed in"}', 401);
    await expect(api.me()).resolves.toEqual({ status: 401, data: { error: 'Not signed in' } });
  });

  it('sends a JSON body with Content-Type and same-origin credentials', async () => {
    const fetchMock = stubFetch('{"id":1,"title":"Buy milk","done":false,"createdAt":5}', 201);
    await expect(api.todos.add('Buy milk')).resolves.toEqual({
      status: 201,
      data: { id: 1, title: 'Buy milk', done: false, createdAt: 5 },
    });
    const { path, init } = lastRequest(fetchMock);
    expect(path).toBe('/api/todos');
    expect(init).toMatchObject({ method: 'POST', body: '{"title":"Buy milk"}', credentials: 'same-origin' });
    expect(new Headers(init.headers).get('Content-Type')).toBe('application/json');
  });

  it('sends no Content-Type for a request without a body', async () => {
    const fetchMock = stubFetch('[]', 200);
    await api.todos.list();
    const { init } = lastRequest(fetchMock);
    expect(init.credentials).toBe('same-origin');
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });

  it('leaves Content-Type to the browser for a file upload', async () => {
    const fetchMock = stubFetch('{"id":1}', 201);
    await api.files.upload(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    const { init } = lastRequest(fetchMock);
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get('file')).toBeInstanceOf(File);
    expect(new Headers(init.headers).has('Content-Type')).toBe(false);
  });
});

describe('api.practice', () => {
  it('returns an object body as data with its status', async () => {
    stubFetch('{"error":"Temporary failure","attempt":2}', 503);
    await expect(api.practice.flaky()).resolves.toEqual({
      status: 503,
      data: { error: 'Temporary failure', attempt: 2 },
      invalidJson: false,
    });
  });

  it('returns data null for an empty body without marking it invalid', async () => {
    stubFetch('', 200);
    await expect(api.practice.data()).resolves.toEqual({ status: 200, data: null, invalidJson: false });
  });

  it.each(['42', 'null', '[{"message":"x"}]', '"text"'])('marks JSON %s that is not an object as invalid', async (body) => {
    stubFetch(body, 200);
    await expect(api.practice.data()).resolves.toEqual({ status: 200, data: null, invalidJson: true });
  });

  it('marks a body that is not JSON as invalid instead of throwing', async () => {
    stubFetch('<html>Bad gateway</html>', 502);
    await expect(api.practice.data()).resolves.toEqual({ status: 502, data: null, invalidJson: true });
  });

  it('sends the abort signal and an encoded query with same-origin credentials', async () => {
    const fetchMock = stubFetch('{"delayMs":1500,"message":"ok"}', 200);
    const signal = new AbortController().signal;
    await api.practice.delay('1 500', signal);
    const { path, init } = lastRequest(fetchMock);
    expect(path).toBe('/api/practice/delay?ms=1%20500');
    expect(init.signal).toBe(signal);
    expect(init.credentials).toBe('same-origin');
  });
});
