import { describe, expect, it } from 'vitest';
import { SEED_CARDS } from '../../worker/seed';
import { client, expectJson } from './client';

type Card = { id: number; title: string; column: string; position: number };

/** 比較しやすいよう、ボードを `[id, column, position]` の並びにする。 */
function layout(cards: Card[]): [number, string, number][] {
  return cards.map((card) => [card.id, card.column, card.position]);
}

async function board(api: ReturnType<typeof client>): Promise<Card[]> {
  const response = await api('GET', '/api/board');
  expect(response.status).toBe(200);
  return ((await response.json()) as { cards: Card[] }).cards;
}

/** カードを動かし、応答のボード全体と、続けて読んだボードが一致することを確かめて返す。 */
async function move(api: ReturnType<typeof client>, id: number, body: unknown): Promise<Card[]> {
  const response = await api('PATCH', `/api/board/cards/${id}`, body);
  expect(response.status).toBe(200);
  const { cards } = (await response.json()) as { cards: Card[] };
  expect(await board(api)).toEqual(cards);
  return cards;
}

const SEED_LAYOUT: [number, string, number][] = [
  [1, 'todo', 0],
  [2, 'todo', 1],
  [3, 'todo', 2],
  [4, 'doing', 0],
  [5, 'doing', 1],
  [6, 'done', 0],
];

describe('board', () => {
  it('seeds 6 cards in column order', async () => {
    const cards = await board(client());
    expect(cards.map(({ title, column }) => ({ title, column }))).toEqual(SEED_CARDS);
    expect(layout(cards)).toEqual(SEED_LAYOUT);
  });

  it('moves a card across columns and renumbers both columns', async () => {
    const api = client();
    const cards = await move(api, 1, { column: 'done', position: 0 });
    expect(layout(cards)).toEqual([
      [2, 'todo', 0],
      [3, 'todo', 1],
      [4, 'doing', 0],
      [5, 'doing', 1],
      [1, 'done', 0],
      [6, 'done', 1],
    ]);
  });

  it('appends to the target column when no position is given', async () => {
    const api = client();
    expect(layout(await move(api, 1, { column: 'doing' }))).toEqual([
      [2, 'todo', 0],
      [3, 'todo', 1],
      [4, 'doing', 0],
      [5, 'doing', 1],
      [1, 'doing', 2],
      [6, 'done', 0],
    ]);
  });

  it('reorders a card within its column', async () => {
    const api = client();
    expect(layout(await move(api, 3, { position: 0 }))).toEqual([
      [3, 'todo', 0],
      [1, 'todo', 1],
      [2, 'todo', 2],
      [4, 'doing', 0],
      [5, 'doing', 1],
      [6, 'done', 0],
    ]);
  });

  it('caps a position past the end of the column at the last slot', async () => {
    const api = client();
    expect(layout(await move(api, 6, { column: 'todo', position: 99 }))).toEqual([
      [1, 'todo', 0],
      [2, 'todo', 1],
      [3, 'todo', 2],
      [6, 'todo', 3],
      [4, 'doing', 0],
      [5, 'doing', 1],
    ]);
  });

  it.each([
    ['an unknown column', { column: 'backlog' }, 'column must be one of todo, doing, done'],
    ['a negative position', { position: -1 }, 'position must be a non-negative integer'],
    ['a fractional position', { position: 1.5 }, 'position must be a non-negative integer'],
    ['a string position', { position: '1' }, 'position must be a non-negative integer'],
  ])('rejects %s with 400 and leaves the board unchanged', async (_label, body, error) => {
    const api = client();
    await expectJson(await api('PATCH', '/api/board/cards/1', body), 400, { error });
    expect(layout(await board(api))).toEqual(SEED_LAYOUT);
  });
});
