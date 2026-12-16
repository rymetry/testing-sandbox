import { test as base } from '@e2e-dev/web';
import { expect, type Screen } from 'e2e';
import type config from '../../e2e.config';

const test = base.extend<Record<string, never>, Record<string, never>, typeof config>({});

async function sendCode(screen: Screen, address: string) {
  const sendForm = screen.getByRole('form', 'Send code');
  await sendForm.getByRole('textbox', 'Email').fill(address);
  await sendForm.getByRole('button', 'Send verification code').click();
  await screen.getByRole('status').filter({ hasText: `Verification code sent to ${address}` }).waitFor();
}

test.describe('email verification practice', () => {
  test('opens from the Components navigation when the local email service is configured', async ({
    app,
    browser,
    screen,
  }) => {
    await app.open('/');

    await screen.getByRole('navigation', 'Components').getByRole('link', 'Email verification').click();

    await expect(browser).toHaveURL('/practice/email');
    await expect(screen.getByRole('heading', 'Email verification', { level: 1 })).toBeVisible();
    await expect(screen.getByTestId('email-service-mode')).not.toBeVisible();
  });

  test('rejects an email address without @', async ({ app, screen }) => {
    await app.open('/practice/email');
    const sendForm = screen.getByRole('form', 'Send code');

    await sendForm.getByRole('textbox', 'Email').fill('invalid-email');
    await sendForm.getByRole('button', 'Send verification code').click();

    await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Email must contain @');
  });

  test('delivers a 6-digit verification code without exposing it on the page', async ({ app, screen, services }) => {
    const inbox = await services.email.createInbox();
    await app.open('/practice/email');
    const sendForm = screen.getByRole('form', 'Send code');

    await sendForm.getByRole('textbox', 'Email').fill(inbox.address);
    await sendForm.getByRole('button', 'Send verification code').click();
    const delivered = await services.email.waitForEmail(inbox.address);

    await expect(screen.getByRole('status')).toHaveText(`Verification code sent to ${inbox.address}`);
    expect(delivered.subject).toBe('Your verification code');
    expect(delivered.code).toMatch(/^\d{6}$/);
    expect(delivered.text).toBe(`Code: ${delivered.code}`);
    await expect(screen.getByText(delivered.code, { exact: false })).not.toBeVisible();
  });

  test('rejects a delivered code when verified against a different email address', async ({
    app,
    screen,
    services,
  }) => {
    const inbox = await services.email.createInbox();
    await app.open('/practice/email');
    await sendCode(screen, inbox.address);
    const delivered = await services.email.waitForEmail(inbox.address);
    const sendForm = screen.getByRole('form', 'Send code');
    const verifyForm = screen.getByRole('form', 'Verify code');

    await sendForm.getByRole('textbox', 'Email').fill('other@example.test');
    await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
    await verifyForm.getByRole('button', 'Verify code').click();

    await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Invalid verification code');
  });

  test('verifies a delivered code for the matching recipient', async ({ app, screen, services }) => {
    const inbox = await services.email.createInbox();
    await app.open('/practice/email');
    await sendCode(screen, inbox.address);
    const delivered = await services.email.waitForEmail(inbox.address);
    const verifyForm = screen.getByRole('form', 'Verify code');

    await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
    await verifyForm.getByRole('button', 'Verify code').click();

    await expect(screen.getByRole('status')).toHaveText(`Verified ${inbox.address}`);
    await expect(verifyForm.getByRole('textbox', 'Verification code')).toHaveValue('');
  });

  test('rejects reusing a verification code that was already consumed', async ({ app, screen, services }) => {
    const inbox = await services.email.createInbox();
    await app.open('/practice/email');
    await sendCode(screen, inbox.address);
    const delivered = await services.email.waitForEmail(inbox.address);
    const verifyForm = screen.getByRole('form', 'Verify code');
    await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
    await verifyForm.getByRole('button', 'Verify code').click();
    await screen.getByRole('status').filter({ hasText: `Verified ${inbox.address}` }).waitFor();

    await verifyForm.getByRole('textbox', 'Verification code').fill(delivered.code);
    await verifyForm.getByRole('button', 'Verify code').click();

    await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText('Invalid verification code');
  });

  test('shows the unconfigured notice without role="status" when delivery is unconfigured', async ({
    app,
    browser,
    screen,
  }) => {
    await browser.route({ method: 'GET', url: '**/api/practice/email/config' }, async (route) => {
      await route.fulfill({ json: { configured: false } });
    });

    await app.open('/practice/email');

    await expect(screen.getByTestId('email-service-mode')).toHaveText(
      'Email delivery service is not configured on this server. Start Testing Sandbox locally with EMAIL_API_URL via e2e services.',
    );
    await expect(screen.getByRole('status')).toHaveCount(0);
  });

  test('shows an error alert when sending a code returns 503', async ({ app, browser, screen }) => {
    await browser.route({ method: 'GET', url: '**/api/practice/email/config' }, async (route) => {
      await route.fulfill({ json: { configured: false } });
    });
    await browser.route({ method: 'POST', url: '**/api/practice/email/send' }, async (route) => {
      await route.fulfill({ status: 503, json: { error: 'Email service is not configured' } });
    });
    await app.open('/practice/email');
    const sendForm = screen.getByRole('form', 'Send code');

    await sendForm.getByRole('textbox', 'Email').fill('alice@example.com');
    await sendForm.getByRole('button', 'Send verification code').click();

    await expect(screen.getByTestId('email-verify-error').getByRole('alert')).toHaveText(
      'Email service is not configured',
    );
  });
});
