import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { MAIN_LINKS } from '../../src/nav';

// Billing は未サインインだと /login へ移るので、リダイレクトは auth-billing.e2e.ts で確かめる。
const OPEN_LINKS = MAIN_LINKS.filter((link) => link.href !== '/settings/billing');

test('opens each main link from the sidebar', async ({ app, screen, browser }) => {
  expect(OPEN_LINKS).toHaveLength(MAIN_LINKS.length - 1);
  await app.open('/');
  const main = screen.getByRole('navigation', 'Main');
  await expect(main.getByRole('link')).toHaveText(MAIN_LINKS.map((link) => link.label));

  for (const link of OPEN_LINKS) {
    await main.getByRole('link', link.label).click();
    await expect(browser).toHaveURL(link.href);
    await expect(browser).toHaveTitle(`${link.label} · Testing Sandbox`);
  }
});

test('serves the app when /todos is opened directly', async ({ app, screen }) => {
  await app.open('/todos');
  await expect(screen.getByRole('heading', 'Todos', { level: 1 })).toBeVisible();
  await expect(screen.getByRole('status')).toHaveText('0 remaining');
});

test('shows Page not found for an unknown path', async ({ app, screen }) => {
  await app.open('/no-such-page');
  await expect(screen.getByRole('heading', 'Page not found', { level: 1 })).toBeVisible();
});
