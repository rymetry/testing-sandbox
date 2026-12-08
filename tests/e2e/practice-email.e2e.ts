import { test as base } from '@e2e-dev/web';
import { expect } from 'e2e';
import type config from '../../e2e.config';

const test = base.extend<Record<string, never>, Record<string, never>, typeof config>({});

test('delivers a verification code to the local defineService receiver and verifies it once for the matching recipient', async ({
  app,
  browser,
  screen,
  services,
}) => {
  const inbox = await services.email.createInbox();

  await app.open('/');
  await screen.getByRole('navigation', 'Components').getByRole('link', 'Email verification').click();
  await expect(browser).toHaveURL('/practice/email');
  await expect(screen.getByRole('heading', 'Email verification', { level: 1 })).toBeVisible();
  await expect(screen.getByTestId('email-service-mode')).not.toBeVisible();

  const sendForm = screen.getByRole('form', 'Send code');
  await sendForm.getByRole('textbox', 'Email').fill('invalid-email');
  await sendForm.getByRole('button', 'Send verification code').click();
  await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Email must contain @');

  await sendForm.getByRole('textbox', 'Email').fill(inbox.address);
  await sendForm.getByRole('button', 'Send verification code').click();

  await expect(screen.getByRole('status')).toHaveText(`Verification code sent to ${inbox.address}`);

  const delivered = await services.email.waitForEmail(inbox.address);
  expect(delivered.subject).toBe('Your verification code');
  expect(delivered.code).toMatch(/^\d{6}$/);
  expect(delivered.text).toBe(`Code: ${delivered.code}`);
  await expect(screen.getByText(delivered.code, { exact: false })).not.toBeVisible();

  const verifyForm = screen.getByRole('form', 'Verify code');
  await sendForm.getByRole('textbox', 'Email').fill('other@example.test');
  await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
  await verifyForm.getByRole('button', 'Verify code').click();
  await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Invalid verification code');

  await sendForm.getByRole('textbox', 'Email').fill(inbox.address);
  await verifyForm.getByRole('button', 'Verify code').click();

  await expect(screen.getByRole('status')).toHaveText(`Verified ${inbox.address}`);
  await expect(verifyForm.getByRole('textbox', 'Verification code')).toHaveValue('');

  await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
  await verifyForm.getByRole('button', 'Verify code').click();
  await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Invalid verification code');
});

test('shows the unconfigured notice paragraph without role="status" and alerts on 503', async ({
  app,
  browser,
  screen,
}) => {
  await browser.route({ method: 'GET', url: '**/api/practice/email/config' }, async (route) => {
    await route.fulfill({ json: { configured: false } });
  });
  await browser.route({ method: 'POST', url: '**/api/practice/email/send' }, async (route) => {
    await route.fulfill({ status: 503, json: { error: 'Email service is not configured' } });
  });

  await app.open('/practice/email');

  await expect(screen.getByTestId('email-service-mode')).toHaveText(
    'Email delivery service is not configured on this server. Start Testing Sandbox locally with EMAIL_API_URL via e2e services.',
  );
  await expect(screen.getByRole('status')).toHaveCount(0);

  const sendForm = screen.getByRole('form', 'Send code');
  await sendForm.getByRole('textbox', 'Email').fill('alice@example.com');
  await sendForm.getByRole('button', 'Send verification code').click();

  await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText(
    'Email service is not configured',
  );
});
