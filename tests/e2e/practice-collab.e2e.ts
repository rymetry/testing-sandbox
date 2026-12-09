import { launch } from '@e2e-dev/core';
import { test } from '@e2e-dev/web';
import { web } from '@e2e-dev/web/engine';
import { expect } from 'e2e';

test('exchanges room chat messages and completes cross-session approval handoff across two independent sessions', async ({
  app,
  browser,
  screen,
}) => {
  await app.open('/');

  const mainNav = screen.getByRole('navigation', 'Main');
  const componentsNav = screen.getByRole('navigation', 'Components');
  await expect(mainNav.getByRole('listitem')).toHaveCount(5);
  await expect(componentsNav.getByRole('listitem')).toHaveCount(25);

  await componentsNav.getByRole('link', 'Shared room').click();
  await expect(browser).toHaveURL('/practice/collab');
  await expect(screen.getByRole('heading', 'Shared room', { level: 1 })).toBeVisible();

  const setup = screen.getByRole('region', 'Room setup');
  const collabError = screen.getByTestId('collab-error').getByRole('alert');

  await setup.getByRole('button', 'Join room').click();
  await expect(collabError).toHaveText('Room ID is required');

  await setup.getByRole('button', 'Generate room').click();
  const roomId = await setup.getByRole('textbox', 'Room ID').inputValue();
  expect(roomId).toMatch(/^[A-Za-z0-9_-]{4,64}$/);

  await setup.getByRole('button', 'Join room').click();
  await expect(collabError).toHaveText('Display name is required');

  await setup.getByRole('textbox', 'Display name').fill('Alice');
  await setup.getByRole('button', 'Join room').click();

  const aliceApproval = screen.getByRole('region', 'Approval handoff');
  const aliceChat = screen.getByRole('region', 'Room chat');
  await expect(aliceApproval.getByRole('status', 'Approval status')).toHaveText('No request yet');
  await expect(aliceChat.getByRole('list', 'Messages')).toBeVisible();
  await expect(aliceChat.getByRole('list', 'Messages').getByRole('listitem')).toHaveCount(0);

  await aliceChat.getByRole('button', 'Send message').click();
  await expect(collabError).toHaveText('Message is required');

  await using host = await launch(web(), { app: { url: app.baseUrl } });
  const peer = await host.newSession();
  await peer.app.open(`/practice/collab?room=${encodeURIComponent(roomId)}`);

  const peerSetup = peer.screen.getByRole('region', 'Room setup');
  await expect(peerSetup.getByRole('textbox', 'Room ID')).toHaveValue(roomId);
  await peerSetup.getByRole('textbox', 'Display name').fill('Bob');
  await peerSetup.getByRole('button', 'Join room').click();

  const peerApproval = peer.screen.getByRole('region', 'Approval handoff');
  const peerChat = peer.screen.getByRole('region', 'Room chat');
  await expect(peerApproval.getByRole('status', 'Approval status')).toHaveText('No request yet');

  await aliceChat.getByRole('textbox', 'Message').fill('Hello from Alice');
  await aliceChat.getByRole('button', 'Send message').click();
  await expect(aliceChat.getByRole('textbox', 'Message')).toHaveValue('');

  await expect(peerChat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText(['Alice: Hello from Alice']);

  await peerChat.getByRole('textbox', 'Message').fill('Ready to review');
  await peerChat.getByRole('button', 'Send message').click();

  await aliceChat.getByRole('button', 'Refresh room').click();
  await expect(aliceChat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
    'Alice: Hello from Alice',
    'Bob: Ready to review',
  ]);

  await aliceApproval.getByRole('button', 'Request approval').click();
  await expect(aliceApproval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');
  await expect(peerApproval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');

  await setup.getByRole('textbox', 'Display name').fill('Bob');
  await aliceApproval.getByRole('button', 'Approve request').click();
  await expect(collabError).toHaveText('Approver must be a different session');
  await expect(aliceApproval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');

  await peerApproval.getByRole('button', 'Approve request').click();
  await expect(peerApproval.getByRole('status', 'Approval status')).toHaveText('Approved by Bob');
  await expect(aliceApproval.getByRole('status', 'Approval status')).toHaveText('Approved by Bob');
});

test('continues syncing when room GET takes over 1s and preserves a new draft typed while message send is in flight', async ({
  app,
  browser,
  screen,
}) => {
  await app.open('/practice/collab');

  const setup = screen.getByRole('region', 'Room setup');
  await setup.getByRole('button', 'Generate room').click();
  const roomId = await setup.getByRole('textbox', 'Room ID').inputValue();
  await setup.getByRole('textbox', 'Display name').fill('Alice');
  await setup.getByRole('button', 'Join room').click();

  const approval = screen.getByRole('region', 'Approval handoff');
  const chat = screen.getByRole('region', 'Room chat');
  const messageTextbox = chat.getByRole('textbox', 'Message');
  await expect(approval.getByRole('status', 'Approval status')).toHaveText('No request yet');

  let notifyIntercepted!: () => void;
  let releaseSend!: () => void;
  const sendIntercepted = new Promise<void>((resolve) => {
    notifyIntercepted = resolve;
  });
  const sendReleased = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });

  await browser.route({ method: 'POST', url: '**/api/practice/rooms/*/messages' }, async (route) => {
    notifyIntercepted();
    await sendReleased;
    await route.continue();
  });

  await messageTextbox.fill('First message');
  await chat.getByRole('button', 'Send message').click();
  await sendIntercepted;

  await messageTextbox.fill('Next draft typed in flight');
  releaseSend();

  await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText(['Alice: First message']);
  await expect(messageTextbox).toHaveValue('Next draft typed in flight');

  await browser.unroute({ method: 'POST', url: '**/api/practice/rooms/*/messages' });

  await browser.route({ method: 'GET', url: '**/api/practice/rooms/*' }, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1400));
    await route.continue();
  });

  const peerApprovalRes = await fetch(
    new URL(`/api/practice/rooms/${encodeURIComponent(roomId)}/approval`, app.baseUrl),
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Id': 'peer_slow_poll_session',
      },
      body: JSON.stringify({ action: 'request', actor: 'Bob' }),
    },
  );
  expect(peerApprovalRes.status).toBe(200);

  await expect(approval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Bob');
});

test('keeps saved message and approval state without false error alert when follow-up room GET fails with non-JSON 502', async ({
  app,
  browser,
  screen,
}) => {
  await app.open('/practice/collab');

  const setup = screen.getByRole('region', 'Room setup');
  await setup.getByRole('button', 'Generate room').click();
  await setup.getByRole('textbox', 'Display name').fill('Alice');
  await setup.getByRole('button', 'Join room').click();

  const approval = screen.getByRole('region', 'Approval handoff');
  const chat = screen.getByRole('region', 'Room chat');
  await expect(approval.getByRole('status', 'Approval status')).toHaveText('No request yet');

  await browser.route({ method: 'GET', url: '**/api/practice/rooms/*' }, async (route) => {
    await route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' });
  });

  await chat.getByRole('textbox', 'Message').fill('Saved despite follow-up 502');
  await chat.getByRole('button', 'Send message').click();
  await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
    'Alice: Saved despite follow-up 502',
  ]);
  await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);

  await approval.getByRole('button', 'Request approval').click();
  await expect(approval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');
  await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);
});

test('accepts 64-emoji display names and 500-emoji messages and wraps unbroken 500-character posts within a 390px mobile viewport', async ({
  app,
  browser,
  screen,
}) => {
  await browser.setViewport({ width: 390, height: 844 });
  await app.open('/practice/collab');

  const emojiName = '😀'.repeat(64);
  const emojiMessage = '😀'.repeat(500);
  const unbrokenName = 'W'.repeat(64);
  const unbrokenMessage = 'W'.repeat(500);

  const setup = screen.getByRole('region', 'Room setup');
  await setup.getByRole('button', 'Generate room').click();
  await setup.getByRole('textbox', 'Display name').fill(emojiName);
  await setup.getByRole('button', 'Join room').click();

  const approval = screen.getByRole('region', 'Approval handoff');
  const chat = screen.getByRole('region', 'Room chat');
  await chat.getByRole('textbox', 'Message').fill(emojiMessage);
  await chat.getByRole('button', 'Send message').click();
  await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
    `${emojiName}: ${emojiMessage}`,
  ]);

  await setup.getByRole('textbox', 'Display name').fill(unbrokenName);
  await approval.getByRole('button', 'Request approval').click();
  await expect(approval.getByRole('status', 'Approval status')).toHaveText(
    `Pending approval from ${unbrokenName}`,
  );

  await chat.getByRole('textbox', 'Message').fill(unbrokenMessage);
  await chat.getByRole('button', 'Send message').click();
  await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
    `${emojiName}: ${emojiMessage}`,
    `${unbrokenName}: ${unbrokenMessage}`,
  ]);
  await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);

  const widths = await browser.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(widths.clientWidth).toBeLessThanOrEqual(390);
  expect(widths.scrollWidth).toBe(widths.clientWidth);
});
