import { describe, expect, it } from 'vitest';
import { client, expectJson } from './client';

type Todo = { id: number; title: string; done: boolean; createdAt: number };

async function addTodo(api: ReturnType<typeof client>, title: string): Promise<Todo> {
  const response = await api('POST', '/api/todos', { title });
  expect(response.status).toBe(201);
  return (await response.json()) as Todo;
}

async function listTodos(api: ReturnType<typeof client>): Promise<Todo[]> {
  const response = await api('GET', '/api/todos');
  expect(response.status).toBe(200);
  return (await response.json()) as Todo[];
}

describe('todos CRUD', () => {
  it('creates todos with a trimmed title and lists them in id order', async () => {
    const api = client();
    const response = await api('GET', '/api/todos');
    expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual([]);

    const first = await addTodo(api, '  Buy milk  ');
    expect(first).toEqual({ id: expect.any(Number), title: 'Buy milk', done: false, createdAt: expect.any(Number) });
    const second = await addTodo(api, 'Walk the dog');
    const third = await addTodo(api, 'Call the bank');

    expect(await listTodos(api)).toEqual([first, second, third]);
    expect([first.id, second.id, third.id]).toEqual([first.id, first.id + 1, first.id + 2]);
  });

  it('updates done and title separately and keeps the other field', async () => {
    const api = client();
    const todo = await addTodo(api, 'Buy milk');

    const doneResponse = await api('PATCH', `/api/todos/${todo.id}`, { done: true });
    expect(doneResponse.status).toBe(200);
    expect(await doneResponse.json()).toEqual({ ...todo, done: true });

    const titleResponse = await api('PATCH', `/api/todos/${todo.id}`, { title: '  Buy oat milk ' });
    expect(titleResponse.status).toBe(200);
    expect(await titleResponse.json()).toEqual({ ...todo, title: 'Buy oat milk', done: true });

    const undoResponse = await api('PATCH', `/api/todos/${todo.id}`, { done: false });
    expect(await undoResponse.json()).toEqual({ ...todo, title: 'Buy oat milk', done: false });
    expect(await listTodos(api)).toEqual([{ ...todo, title: 'Buy oat milk', done: false }]);
  });

  it('deletes a todo once and answers 404 afterwards', async () => {
    const api = client();
    const kept = await addTodo(api, 'Keep me');
    const removed = await addTodo(api, 'Remove me');

    const response = await api('DELETE', `/api/todos/${removed.id}`);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe('');
    expect(await listTodos(api)).toEqual([kept]);

    await expectJson(await api('DELETE', `/api/todos/${removed.id}`), 404, { error: 'Not found' });
    expect(await listTodos(api)).toEqual([kept]);
  });
});

describe('todos validation', () => {
  it.each([
    ['an empty title', { title: '' }],
    ['a whitespace-only title', { title: '   ' }],
    ['a non-string title', { title: 42 }],
    ['no title', {}],
  ])('rejects %s with 400 and adds nothing', async (_label, body) => {
    const api = client();
    await expectJson(await api('POST', '/api/todos', body), 400, { error: 'title is required' });
    expect(await listTodos(api)).toEqual([]);
  });

  it.each([
    ['a non-object body', null, 'JSON body is required'],
    ['a non-boolean done', { done: 'true' }, 'done must be a boolean'],
    ['a whitespace-only title', { title: '  ' }, 'title must be a non-empty string'],
    ['a non-string title', { title: 7 }, 'title must be a non-empty string'],
  ])('rejects a PATCH with %s and leaves the todo unchanged', async (_label, body, error) => {
    const api = client();
    const todo = await addTodo(api, 'Buy milk');
    await expectJson(await api('PATCH', `/api/todos/${todo.id}`, body), 400, { error });
    expect(await listTodos(api)).toEqual([todo]);
  });

  it('answers 404 for a PATCH to an unknown id', async () => {
    const api = client();
    const todo = await addTodo(api, 'Buy milk');
    await expectJson(await api('PATCH', `/api/todos/${todo.id + 1}`, { done: true }), 404, { error: 'Not found' });
    expect(await listTodos(api)).toEqual([todo]);
  });

  it('answers 404 for an unknown /api path', async () => {
    await expectJson(await client()('GET', '/api/todo'), 404, { error: 'Not found' });
  });

  it.each([
    ['PUT', '/api/todos', 'GET, POST'],
    ['GET', '/api/todos/1', 'PATCH, DELETE'],
  ])('rejects %s %s with 405 and the allowed methods', async (method, path, allow) => {
    const response = await client()(method, path);
    expect(response.headers.get('Allow')).toBe(allow);
    await expectJson(response, 405, { error: 'Method not allowed' });
  });
});
