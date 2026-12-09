export const BUSINESS_OPEN_HOUR_UTC = 9;
export const BUSINESS_CLOSE_HOUR_UTC = 18;
export const COUNTDOWN_DURATION_SECONDS = 60;
export const COUNTDOWN_STEP_MS = 1000;
export const HEARTBEAT_INTERVAL_MS = 500;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatUtcTimestamp(epochMs: number): string {
  const date = new Date(epochMs);
  const year = date.getUTCFullYear();
  const month = pad2(date.getUTCMonth() + 1);
  const day = pad2(date.getUTCDate());
  const hours = pad2(date.getUTCHours());
  const minutes = pad2(date.getUTCMinutes());
  const seconds = pad2(date.getUTCSeconds());
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds} UTC`;
}

export function isBusinessHoursUtc(epochMs: number): boolean {
  const hour = new Date(epochMs).getUTCHours();
  return hour >= BUSINESS_OPEN_HOUR_UTC && hour < BUSINESS_CLOSE_HOUR_UTC;
}

export function formatServiceWindow(epochMs: number): string {
  return isBusinessHoursUtc(epochMs) ? 'Open (09:00-18:00 UTC)' : 'Closed (outside 09:00-18:00 UTC)';
}

export function remainingCountdownSeconds(deadlineMs: number, nowMs: number): number {
  if (nowMs >= deadlineMs) return 0;
  return Math.ceil((deadlineMs - nowMs) / COUNTDOWN_STEP_MS);
}

export function formatCountdownStatus(remainingSeconds: number | null): string {
  if (remainingSeconds === null) return 'Idle';
  if (remainingSeconds <= 0) return 'Token expired';
  return `Expires in ${remainingSeconds}s`;
}
