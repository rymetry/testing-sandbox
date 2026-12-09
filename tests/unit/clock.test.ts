import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatCountdownStatus,
  formatServiceWindow,
  formatUtcTimestamp,
  isBusinessHoursUtc,
  remainingCountdownSeconds,
} from '../../src/pages/practice/clock';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('clock practice helpers', () => {
  it.each(['America/New_York', 'Asia/Tokyo'])(
    'formats epoch timestamps and evaluates UTC business hours independent of %s local time zone',
    (timeZone) => {
      vi.stubEnv('TZ', timeZone);

      expect(formatUtcTimestamp(Date.UTC(2026, 0, 5, 4, 3, 2))).toBe('2026-01-05 04:03:02 UTC');
      expect(formatUtcTimestamp(Date.UTC(2026, 11, 19, 17, 45, 59))).toBe('2026-12-19 17:45:59 UTC');

      const beforeOpen = Date.UTC(2026, 11, 9, 8, 59, 59, 999);
      const atOpen = Date.UTC(2026, 11, 9, 9, 0, 0, 0);
      const beforeClose = Date.UTC(2026, 11, 9, 17, 59, 59, 999);
      const atClose = Date.UTC(2026, 11, 9, 18, 0, 0, 0);

      expect(isBusinessHoursUtc(beforeOpen)).toBe(false);
      expect(formatServiceWindow(beforeOpen)).toBe('Closed (outside 09:00-18:00 UTC)');

      expect(isBusinessHoursUtc(atOpen)).toBe(true);
      expect(formatServiceWindow(atOpen)).toBe('Open (09:00-18:00 UTC)');

      expect(isBusinessHoursUtc(beforeClose)).toBe(true);
      expect(formatServiceWindow(beforeClose)).toBe('Open (09:00-18:00 UTC)');

      expect(isBusinessHoursUtc(atClose)).toBe(false);
      expect(formatServiceWindow(atClose)).toBe('Closed (outside 09:00-18:00 UTC)');
    },
  );

  it('computes remaining countdown seconds and status strings at every boundary', () => {
    const deadline = 100_000;
    expect(remainingCountdownSeconds(deadline, 40_000)).toBe(60);
    expect(remainingCountdownSeconds(deadline, 40_001)).toBe(60);
    expect(remainingCountdownSeconds(deadline, 40_999)).toBe(60);
    expect(remainingCountdownSeconds(deadline, 41_000)).toBe(59);
    expect(remainingCountdownSeconds(deadline, 99_999)).toBe(1);
    expect(remainingCountdownSeconds(deadline, 100_000)).toBe(0);
    expect(remainingCountdownSeconds(deadline, 100_500)).toBe(0);

    expect(formatCountdownStatus(null)).toBe('Idle');
    expect(formatCountdownStatus(60)).toBe('Expires in 60s');
    expect(formatCountdownStatus(1)).toBe('Expires in 1s');
    expect(formatCountdownStatus(0)).toBe('Token expired');
    expect(formatCountdownStatus(-1)).toBe('Token expired');
  });
});
