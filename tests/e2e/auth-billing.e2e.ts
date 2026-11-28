import { test } from '@e2e-dev/web';
import { expect } from 'e2e';
import { SEED_USERS } from '../../worker/seed';

test('signs in from the Billing redirect, upgrades to Pro, and signs out', async ({ app, screen, browser }) => {
  const main = screen.getByRole('navigation', 'Main');
  await app.open('/');
  await main.getByRole('link', 'Billing').click();
  await expect(browser).toHaveURL('/login');

  await screen.getByLabel('Username').fill('alice');
  await screen.getByLabel('Password').fill(SEED_USERS.alice!.password);
  await screen.getByRole('button', 'Sign in').click();
  await expect(browser).toHaveURL('/todos');
  await expect(screen.getByText('Signed in as alice')).toBeVisible();

  await main.getByRole('link', 'Billing').click();
  const plan = screen.getByRole('status');
  await expect(plan).toHaveText('Current plan: Free');
  await screen.getByRole('button', 'Upgrade to Pro').click();
  const dialog = screen.getByRole('dialog', 'Upgrade to Pro?');
  await dialog.getByRole('button', 'Confirm').click();
  await expect(plan).toHaveText('Current plan: Pro');
  await expect(dialog).toBeHidden();
  await expect(screen.getByRole('button', 'Upgrade to Pro')).toBeHidden();

  await screen.getByRole('button', 'Sign out').click();
  await expect(browser).toHaveURL('/');
  await expect(screen.getByRole('link', 'Sign in')).toBeVisible();
  // サーバー側でもサインアウトしていれば、Billing は再び /login へ移す。
  await main.getByRole('link', 'Billing').click();
  await expect(browser).toHaveURL('/login');
});
