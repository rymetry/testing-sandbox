import { describe, test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { MAIN_LINKS } from '../../src/nav';

// Billing は未サインインだと /login へ移るので、リダイレクトは auth-billing.e2e.ts で確かめる。
const OPEN_LINKS = MAIN_LINKS.filter((link) => link.href !== '/settings/billing');
if (OPEN_LINKS.length !== MAIN_LINKS.length - 1) {
  throw new Error('Expected MAIN_LINKS to contain /settings/billing once.');
}

describe('navigation', () => {
  test('shows the main sidebar links in contract order', async ({ app, screen }) => {
    await app.open('/');

    await expect(screen.getByRole('navigation', 'Main').getByRole('link')).toHaveText(
      MAIN_LINKS.map((link) => link.label),
    );
  });

  test.each(OPEN_LINKS)('opens $label from the sidebar', async ({ label, href }, { app, screen, browser }) => {
    await app.open(href === '/' ? '/todos' : '/');

    await screen.getByRole('navigation', 'Main').getByRole('link', label).click();

    await expect(browser).toHaveURL(href);
    await expect(browser).toHaveTitle(`${label} · Testing Sandbox`);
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
});
