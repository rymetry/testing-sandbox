import { describe, test, type Browser } from '@e2e-dev/web';
import { expect, type App, type Screen } from 'e2e';

const BUSINESS_HOUR_CASES = [
  {
    label: '08:59:59 UTC (just before opening)',
    initialIso: '2026-12-09T12:00:00Z',
    initialWindowText: 'Open (09:00-18:00 UTC)',
    iso: '2026-12-09T08:59:59Z',
    formatted: '2026-12-09 08:59:59 UTC',
    windowText: 'Closed (outside 09:00-18:00 UTC)',
  },
  {
    label: '09:00:00 UTC (opening boundary)',
    initialIso: '2026-12-09T08:00:00Z',
    initialWindowText: 'Closed (outside 09:00-18:00 UTC)',
    iso: '2026-12-09T09:00:00Z',
    formatted: '2026-12-09 09:00:00 UTC',
    windowText: 'Open (09:00-18:00 UTC)',
  },
  {
    label: '17:59:59 UTC (just before closing)',
    initialIso: '2026-12-09T18:30:00Z',
    initialWindowText: 'Closed (outside 09:00-18:00 UTC)',
    iso: '2026-12-09T17:59:59Z',
    formatted: '2026-12-09 17:59:59 UTC',
    windowText: 'Open (09:00-18:00 UTC)',
  },
  {
    label: '18:00:00 UTC (closing boundary)',
    initialIso: '2026-12-09T12:00:00Z',
    initialWindowText: 'Open (09:00-18:00 UTC)',
    iso: '2026-12-09T18:00:00Z',
    formatted: '2026-12-09 18:00:00 UTC',
    windowText: 'Closed (outside 09:00-18:00 UTC)',
  },
];

async function openClockPage(app: App, browser: Browser, screen: Screen, iso: string) {
  await browser.clock.install({ time: iso });
  await browser.clock.pauseAt(iso);
  await app.open('/practice/clock');
  // ClockPage のマウントとタイマー登録が完了してから仮想時計を進める。
  await screen
    .getByRole('region', 'Heartbeat ticker')
    .getByRole('status', 'Heartbeat count')
    .filter({ hasText: /^Ticks: 0$/ })
    .waitFor();
}

describe('clock and timers practice', () => {
  test('opens from the Components navigation in its initial idle state', async ({ app, browser, screen }) => {
    await browser.clock.install({ time: '2026-12-09T10:00:00Z' });
    await browser.clock.pauseAt('2026-12-09T10:00:00Z');
    await app.open('/');

    await screen.getByRole('navigation', 'Components').getByRole('link', 'Clock & timers').click();

    await expect(browser).toHaveURL('/practice/clock');
    await expect(screen.getByRole('heading', 'Clock & timers', { level: 1 })).toBeVisible();
    await expect(screen.getByRole('region', 'Token countdown').getByRole('status', 'Countdown status')).toHaveText(
      'Idle',
    );
    await expect(screen.getByRole('region', 'Heartbeat ticker').getByRole('status', 'Heartbeat count')).toHaveText(
      'Ticks: 0',
    );
    await expect(
      screen.getByRole('region', 'Heartbeat ticker').getByRole('status', 'Heartbeat count'),
    ).toHaveAttribute('aria-live', 'off');
  });

  test.each(BUSINESS_HOUR_CASES)(
    'reports UTC business hours at $label',
    async ({ initialIso, initialWindowText, iso, formatted, windowText }, { app, browser, screen }) => {
      await openClockPage(app, browser, screen, initialIso);
      const businessRegion = screen.getByRole('region', 'Business hours');
      await businessRegion.getByRole('status', 'Service window').filter({ hasText: initialWindowText }).waitFor();

      await browser.clock.setFixedTime(iso);
      await businessRegion.getByRole('button', 'Check time').click();

      await expect(businessRegion.getByRole('status', 'Current time')).toHaveText(formatted);
      await expect(businessRegion.getByRole('status', 'Service window')).toHaveText(windowText);
    },
  );

  test('advances countdown and heartbeat via fastForward while keeping wall clock fixed', async ({
    app,
    browser,
    screen,
  }) => {
    await openClockPage(app, browser, screen, '2026-12-09T18:00:00Z');
    await browser.clock.setFixedTime('2026-12-09T18:00:00Z');
    const businessRegion = screen.getByRole('region', 'Business hours');
    const countdownRegion = screen.getByRole('region', 'Token countdown');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');

    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await browser.clock.fastForward('00:25');
    await businessRegion.getByRole('button', 'Check time').click();

    await expect(countdownRegion.getByRole('status', 'Countdown status')).toHaveText('Expires in 35s');
    await expect(tickerRegion.getByRole('status', 'Heartbeat count')).toHaveText('Ticks: 1');
    await expect(businessRegion.getByRole('status', 'Current time')).toHaveText('2026-12-09 18:00:00 UTC');
    await expect(businessRegion.getByRole('status', 'Service window')).toHaveText(
      'Closed (outside 09:00-18:00 UTC)',
    );
  });

  test('fires every intermediate heartbeat tick during runFor under fixed wall clock', async ({
    app,
    browser,
    screen,
  }) => {
    await openClockPage(app, browser, screen, '2026-12-09T18:00:00Z');
    await browser.clock.setFixedTime('2026-12-09T18:00:00Z');
    const countdownRegion = screen.getByRole('region', 'Token countdown');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await browser.clock.fastForward('00:25');
    await countdownRegion.getByRole('status', 'Countdown status').filter({ hasText: /^Expires in 35s$/ }).waitFor();

    await browser.clock.runFor(1000);

    await expect(countdownRegion.getByRole('status', 'Countdown status')).toHaveText('Expires in 34s');
    await expect(tickerRegion.getByRole('status', 'Heartbeat count')).toHaveText('Ticks: 3');
  });

  test('expires the 60s countdown after advancing the remaining seconds', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T18:00:00Z');
    await browser.clock.setFixedTime('2026-12-09T18:00:00Z');
    const countdownRegion = screen.getByRole('region', 'Token countdown');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await browser.clock.fastForward('00:25');
    await browser.clock.runFor(1000);
    await countdownRegion.getByRole('status', 'Countdown status').filter({ hasText: /^Expires in 34s$/ }).waitFor();

    await browser.clock.fastForward('00:34');

    await expect(countdownRegion.getByRole('status', 'Countdown status')).toHaveText('Token expired');
    await expect(tickerRegion.getByRole('status', 'Heartbeat count')).toHaveText('Ticks: 4');
  });

  test('keeps heartbeat at 0 ticks at 499ms after reset', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T10:00:00Z');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
    const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');
    await browser.clock.runFor(1250);
    await heartbeatCount.filter({ hasText: /^Ticks: 2$/ }).waitFor();

    await tickerRegion.getByRole('button', 'Reset ticks').click();
    await heartbeatCount.filter({ hasText: /^Ticks: 0$/ }).waitFor();
    await browser.clock.runFor(499);

    await expect(heartbeatCount).toHaveText('Ticks: 0');
  });

  test('increments heartbeat to 1 tick at 500ms after reset', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T10:00:00Z');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
    const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');
    await browser.clock.runFor(1250);
    await heartbeatCount.filter({ hasText: /^Ticks: 2$/ }).waitFor();

    await tickerRegion.getByRole('button', 'Reset ticks').click();
    await heartbeatCount.filter({ hasText: /^Ticks: 0$/ }).waitFor();
    await browser.clock.runFor(500);

    await expect(heartbeatCount).toHaveText('Ticks: 1');
  });

  test('restarts a running countdown to 60s without keeping the earlier timer', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T10:00:00Z');
    const countdownRegion = screen.getByRole('region', 'Token countdown');
    const countdownStatus = countdownRegion.getByRole('status', 'Countdown status');
    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await browser.clock.fastForward('00:21');
    await countdownStatus.filter({ hasText: /^Expires in 39s$/ }).waitFor();

    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await countdownStatus.filter({ hasText: /^Expires in 60s$/ }).waitFor();
    await browser.clock.fastForward('00:45');

    await expect(countdownStatus).toHaveText('Expires in 15s');
  });

  test('restarts the countdown to 60s after it expires', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T10:00:00Z');
    const countdownRegion = screen.getByRole('region', 'Token countdown');
    const countdownStatus = countdownRegion.getByRole('status', 'Countdown status');
    await countdownRegion.getByRole('button', 'Start 60s countdown').click();
    await browser.clock.fastForward('01:00');
    await countdownStatus.filter({ hasText: /^Token expired$/ }).waitFor();

    await countdownRegion.getByRole('button', 'Start 60s countdown').click();

    await expect(countdownStatus).toHaveText('Expires in 60s');
  });

  test('resumes real-time heartbeat ticks after clock.resume', async ({ app, browser, screen }) => {
    await openClockPage(app, browser, screen, '2026-12-09T10:00:00Z');
    const tickerRegion = screen.getByRole('region', 'Heartbeat ticker');
    const heartbeatCount = tickerRegion.getByRole('status', 'Heartbeat count');
    await browser.clock.runFor(1000);
    await heartbeatCount.filter({ hasText: /^Ticks: 2$/ }).waitFor();
    await tickerRegion.getByRole('button', 'Reset ticks').click();
    await heartbeatCount.filter({ hasText: /^Ticks: 0$/ }).waitFor();

    await browser.clock.resume();

    await expect(heartbeatCount).not.toHaveText('Ticks: 0');
  });
});
