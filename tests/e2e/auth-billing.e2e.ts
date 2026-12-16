import { describe, test } from '@e2e-dev/web';
import { credentials, expect, type App, type Screen } from 'e2e';

async function signInAsAlice(app: App, screen: Screen) {
  const alice = credentials.user('alice');
  await app.open('/login');
  await screen.getByLabel('Username').fill(alice.username);
  await screen.getByLabel('Password').fill(alice.password);
  await screen.getByRole('button', 'Sign in').click();
  await screen.getByText('Signed in as alice').waitFor();
}

describe('auth and billing', () => {
  test('redirects an unauthenticated visitor from Billing to login', async ({ app, browser, screen }) => {
    await app.open('/');

    await screen.getByRole('navigation', 'Main').getByRole('link', 'Billing').click();

    await expect(browser).toHaveURL('/login');
  });

  test('signs in as alice after the Billing redirect', async ({ app, browser, screen }) => {
    const alice = credentials.user('alice');
    await app.open('/');
    await screen.getByRole('navigation', 'Main').getByRole('link', 'Billing').click();
    await screen.getByRole('button', 'Sign in').waitFor();

    await screen.getByLabel('Username').fill(alice.username);
    await screen.getByLabel('Password').fill(alice.password);
    await screen.getByRole('button', 'Sign in').click();

    await expect(browser).toHaveURL('/todos');
    await expect(screen.getByText('Signed in as alice')).toBeVisible();
  });

  test('upgrades the signed-in account from Free to Pro', async ({ app, screen }) => {
    const plan = screen.getByRole('status');
    const dialog = screen.getByRole('dialog', 'Upgrade to Pro?');
    const upgradeButton = screen.getByRole('button', 'Upgrade to Pro');
    await signInAsAlice(app, screen);
    await screen.getByRole('navigation', 'Main').getByRole('link', 'Billing').click();
    await plan.filter({ hasText: /^Current plan: Free$/ }).waitFor();

    await upgradeButton.click();
    await dialog.getByRole('button', 'Confirm').click();

    await expect(plan).toHaveText('Current plan: Pro');
    await expect(dialog).toBeHidden();
    await expect(upgradeButton).toBeHidden();
  });

  test('signs out back to the home page', async ({ app, browser, screen }) => {
    await signInAsAlice(app, screen);

    await screen.getByRole('button', 'Sign out').click();

    await expect(browser).toHaveURL('/');
    await expect(screen.getByRole('link', 'Sign in')).toBeVisible();
  });

  test('gates Billing behind login again after signing out', async ({ app, browser, screen }) => {
    await signInAsAlice(app, screen);
    await screen.getByRole('button', 'Sign out').click();
    await screen.getByRole('link', 'Sign in').waitFor();

    // サーバー側でもサインアウトしていれば、Billing は再び /login へ移す。
    await screen.getByRole('navigation', 'Main').getByRole('link', 'Billing').click();

    await expect(browser).toHaveURL('/login');
    await expect(screen.getByRole('link', 'Sign in')).toBeVisible();
  });
});
