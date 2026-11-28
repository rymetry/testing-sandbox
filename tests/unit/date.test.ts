import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { addDays, fromIso, toIso } from '../../src/ui/DatePicker';

// UTC より西（UTC-5）と東（UTC+9）の両方で、UTC 解釈による日付のずれを検出する。
// 2 列目は 1 月の getTimezoneOffset()（UTC との差を分で表し、西が正になる）。
describe.each([
  ['America/New_York', 300],
  ['Asia/Tokyo', -540],
])('in %s', (timeZone, januaryOffsetMinutes) => {
  beforeAll(() => {
    vi.stubEnv('TZ', timeZone);
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('runs with the time zone applied', () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(januaryOffsetMinutes);
  });

  // Date はタイムゾーンを切り替えた後に作るため、各テストの中で組み立てる。
  describe('toIso', () => {
    it.each([0, 23])('formats a local time at %i:30 as its zero-padded local date', (hour) => {
      expect(toIso(new Date(2026, 0, 5, hour, 30))).toBe('2026-01-05');
    });

    it('formats two-digit months and days as they are', () => {
      expect(toIso(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
    });
  });

  describe('fromIso', () => {
    it('parses YYYY-MM-DD as local midnight', () => {
      expect(fromIso('2026-03-01')).toEqual(new Date(2026, 2, 1));
    });

    it.each(['2024-02-29', '2026-01-31', '2026-12-31'])('round-trips %s through toIso', (value) => {
      expect(toIso(fromIso(value))).toBe(value);
    });
  });

  describe('addDays', () => {
    it.each([
      ['2026-01-31', 1, '2026-02-01'],
      ['2024-02-28', 1, '2024-02-29'],
      ['2026-12-31', 1, '2027-01-01'],
      ['2027-01-01', -1, '2026-12-31'],
      // 米国の夏時間が終わる 2026-11-01 をまたいでも、24 時間ではなく暦の日で進む。
      ['2026-10-31', 2, '2026-11-02'],
    ])('moves %s by %i days to %s', (start, days, expected) => {
      expect(toIso(addDays(fromIso(start), days))).toBe(expected);
    });

    it('leaves the given date unchanged', () => {
      const start = fromIso('2026-01-31');
      addDays(start, 1);
      expect(toIso(start)).toBe('2026-01-31');
    });
  });
});
