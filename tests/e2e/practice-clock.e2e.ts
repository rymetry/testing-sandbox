import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('checks UTC business hours across boundaries with install and setFixedTime', async ({ app, browser, screen }) => {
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
});

test('advances countdown and heartbeat timers with pauseAt, runFor, fastForward, and resume', async ({
  app,
  browser,
  screen,
}) => {
  await browser.clock.install({ time: '2026-12-09T10:00:00Z' });
  await browser.clock.pauseAt('2026-12-09T10:00:00Z');
  await app.open('/practice/clock');

  const countdownRegion = screen.getByRole('region', 'Token countdown');
  const countdownStatus = countdownRegion.getByRole('status', 'Countdown status');
  const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
  const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');

  await expect(countdownStatus).toHaveText('Idle');
  await expect(heartbeatCount).toHaveText('Ticks: 0');

  await countdownRegion.getByRole('button', 'Start 60s countdown').click();
  await expect(countdownStatus).toHaveText('Expires in 60s');

  await browser.clock.runFor(1500);
  await expect(countdownStatus).toHaveText('Expires in 59s');
  await expect(heartbeatCount).toHaveText('Ticks: 3');

  await tickerRegion.getByRole('button', 'Reset ticks').click();
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.runFor(499);
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.runFor(1);
  await expect(heartbeatCount).toHaveText('Ticks: 1');

  await browser.clock.fastForward('00:58');
  await expect(countdownStatus).toHaveText('Token expired');

  await tickerRegion.getByRole('button', 'Reset ticks').click();
  await expect(heartbeatCount).toHaveText('Ticks: 0');
  await browser.clock.resume();
  await expect(heartbeatCount).not.toHaveText('Ticks: 0');
});
