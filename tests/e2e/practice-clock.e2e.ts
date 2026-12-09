import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('checks UTC business hours across boundaries with setFixedTime while countdown still advances via monotonic time', async ({
  app,
  browser,
  screen,
}) => {
  await browser.clock.install({ time: '2026-12-09T08:59:59Z' });
  await browser.clock.pauseAt('2026-12-09T08:59:59Z');
  await app.open('/');
  await screen.getByRole('navigation', 'Components').getByRole('link', 'Clock & timers').click();

  await expect(browser).toHaveURL('/practice/clock');
  await expect(screen.getByRole('heading', 'Clock & timers', { level: 1 })).toBeVisible();

  const businessRegion = screen.getByRole('region', 'Business hours');
  const currentTime = businessRegion.getByRole('status', 'Current time');
  const serviceWindow = businessRegion.getByRole('status', 'Service window');
  const checkTimeButton = businessRegion.getByRole('button', 'Check time');
  const countdownRegion = screen.getByRole('region', 'Token countdown');
  const startCountdownButton = countdownRegion.getByRole('button', 'Start 60s countdown');
  const countdownStatus = countdownRegion.getByRole('status', 'Countdown status');
  const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
  const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');

  await expect(heartbeatCount).toHaveAttribute('aria-live', 'off');
  await expect(currentTime).toHaveText('2026-12-09 08:59:59 UTC');
  await expect(serviceWindow).toHaveText('Closed (outside 09:00-18:00 UTC)');

  await browser.clock.setFixedTime('2026-12-09T09:00:00Z');
  await checkTimeButton.click();
  await expect(currentTime).toHaveText('2026-12-09 09:00:00 UTC');
  await expect(serviceWindow).toHaveText('Open (09:00-18:00 UTC)');

  await browser.clock.setFixedTime('2026-12-09T17:59:59Z');
  await checkTimeButton.click();
  await expect(currentTime).toHaveText('2026-12-09 17:59:59 UTC');
  await expect(serviceWindow).toHaveText('Open (09:00-18:00 UTC)');

  await browser.clock.setFixedTime('2026-12-09T18:00:00Z');
  await checkTimeButton.click();
  await expect(currentTime).toHaveText('2026-12-09 18:00:00 UTC');
  await expect(serviceWindow).toHaveText('Closed (outside 09:00-18:00 UTC)');

  await startCountdownButton.click();
  await expect(countdownStatus).toHaveText('Expires in 60s');

  await browser.clock.fastForward('00:25');
  await expect(countdownStatus).toHaveText('Expires in 35s');
  await expect(heartbeatCount).toHaveText('Ticks: 1');
  await checkTimeButton.click();
  await expect(currentTime).toHaveText('2026-12-09 18:00:00 UTC');
  await expect(serviceWindow).toHaveText('Closed (outside 09:00-18:00 UTC)');

  await browser.clock.runFor(1000);
  await expect(countdownStatus).toHaveText('Expires in 34s');
  await expect(heartbeatCount).toHaveText('Ticks: 3');

  await browser.clock.fastForward('00:34');
  await expect(countdownStatus).toHaveText('Token expired');
  await expect(heartbeatCount).toHaveText('Ticks: 4');
});

test('advances, resets, and restarts countdown and heartbeat timers with pauseAt, runFor, fastForward, and resume', async ({
  app,
  browser,
  screen,
}) => {
  await browser.clock.install({ time: '2026-12-09T10:00:00Z' });
  await browser.clock.pauseAt('2026-12-09T10:00:00Z');
  await app.open('/practice/clock');

  const countdownRegion = screen.getByRole('region', 'Token countdown');
  const startCountdownButton = countdownRegion.getByRole('button', 'Start 60s countdown');
  const countdownStatus = countdownRegion.getByRole('status', 'Countdown status');
  const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
  const resetTicksButton = tickerRegion.getByRole('button', 'Reset ticks');
  const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');

  await expect(countdownStatus).toHaveText('Idle');
  await expect(heartbeatCount).toHaveText('Ticks: 0');

  await startCountdownButton.click();
  await expect(countdownStatus).toHaveText('Expires in 60s');

  await browser.clock.runFor(1250);
  await expect(countdownStatus).toHaveText('Expires in 59s');
  await expect(heartbeatCount).toHaveText('Ticks: 2');

  await resetTicksButton.click();
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.runFor(499);
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.runFor(1);
  await expect(heartbeatCount).toHaveText('Ticks: 1');

  await browser.clock.fastForward('00:20');
  await expect(countdownStatus).toHaveText('Expires in 39s');

  await startCountdownButton.click();
  await expect(countdownStatus).toHaveText('Expires in 60s');
  await browser.clock.fastForward('00:45');
  await expect(countdownStatus).toHaveText('Expires in 15s');
  await browser.clock.fastForward('00:15');
  await expect(countdownStatus).toHaveText('Token expired');

  await startCountdownButton.click();
  await expect(countdownStatus).toHaveText('Expires in 60s');

  await resetTicksButton.click();
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.resume();
  await expect(heartbeatCount).not.toHaveText('Ticks: 0');
});
