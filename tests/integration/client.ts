import { expect, inject } from 'vitest';

export const baseUrl = inject('baseUrl');

export async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual(body);
}

/**
 * sid を `X-Session-Id` で送るリクエスト関数を返す。sid ごとに Durable Object が分かれるので、
 * 既定のランダムな sid を使うテストは後始末なしで互いに独立する。body は JSON にして送る。
 */
export function client(sid: string = crypto.randomUUID()) {
  return (method: string, path: string, body?: unknown) =>
    fetch(new URL(path, baseUrl), {
      method,
      headers: body === undefined ? { 'X-Session-Id': sid } : { 'X-Session-Id': sid, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}
