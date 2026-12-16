import { launch } from '@e2e-dev/core';
import { describe, test } from '@e2e-dev/web';
import { web } from '@e2e-dev/web/engine';
import { expect, type Screen } from 'e2e';

async function joinNewRoom(screen: Screen, displayName: string): Promise<string> {
  const setup = screen.getByRole('region', 'Room setup');
  await setup.getByRole('button', 'Generate room').click();
  const roomId = await setup.getByRole('textbox', 'Room ID').inputValue();
  if (!roomId) {
    throw new Error('Generate room did not populate Room ID.');
  }
  await setup.getByRole('textbox', 'Display name').fill(displayName);
  await setup.getByRole('button', 'Join room').click();
  await screen
    .getByRole('region', 'Approval handoff')
    .getByRole('status', 'Approval status')
    .filter({ hasText: /^No request yet$/ })
    .waitFor();
  return roomId;
}

describe('shared room practice', () => {
  test('opens from the Components navigation with the expected sidebar counts', async ({ app, browser, screen }) => {
    await app.open('/');

    await screen.getByRole('navigation', 'Components').getByRole('link', 'Shared room').click();

    await expect(browser).toHaveURL('/practice/collab');
    await expect(screen.getByRole('heading', 'Shared room', { level: 1 })).toBeVisible();
    await expect(screen.getByRole('navigation', 'Main').getByRole('listitem')).toHaveCount(5);
    await expect(screen.getByRole('navigation', 'Components').getByRole('listitem')).toHaveCount(25);
  });

  test('validates that room ID is required before joining', async ({ app, screen }) => {
    await app.open('/practice/collab');

    await screen.getByRole('region', 'Room setup').getByRole('button', 'Join room').click();

    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveText('Room ID is required');
  });

  test('generates a valid room ID and requires a display name before joining', async ({ app, screen }) => {
    await app.open('/practice/collab');
    const setup = screen.getByRole('region', 'Room setup');

    await setup.getByRole('button', 'Generate room').click();
    await setup.getByRole('button', 'Join room').click();

    await expect(setup.getByRole('textbox', 'Room ID')).toHaveValue(/^[A-Za-z0-9_-]{4,64}$/);
    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveText('Display name is required');
  });

  test('validates that message text is required after joining a room', async ({ app, screen }) => {
    await app.open('/practice/collab');
    await joinNewRoom(screen, 'Alice');
    const chat = screen.getByRole('region', 'Room chat');

    await chat.getByRole('button', 'Send message').click();

    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveText('Message is required');
    await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveCount(0);
  });

  test('prefills the room ID from the room query parameter', async ({ app, screen }) => {
    await app.open('/practice/collab');
    const roomId = await joinNewRoom(screen, 'Alice');

    await using host = await launch(web(), { app: { url: app.baseUrl } });
    const peer = await host.newSession();
    await peer.app.open(`/practice/collab?room=${encodeURIComponent(roomId)}`);

    await expect(peer.screen.getByRole('region', 'Room setup').getByRole('textbox', 'Room ID')).toHaveValue(roomId);
  });

  test('syncs chat messages across two independent sessions', async ({ app, screen }) => {
    await app.open('/practice/collab');
    const roomId = await joinNewRoom(screen, 'Alice');
    const aliceChat = screen.getByRole('region', 'Room chat');

    await using host = await launch(web(), { app: { url: app.baseUrl } });
    const peer = await host.newSession();
    await peer.app.open(`/practice/collab?room=${encodeURIComponent(roomId)}`);
    const peerSetup = peer.screen.getByRole('region', 'Room setup');
    await peerSetup.getByRole('textbox', 'Display name').fill('Bob');
    await peerSetup.getByRole('button', 'Join room').click();
    await peer.screen
      .getByRole('region', 'Approval handoff')
      .getByRole('status', 'Approval status')
      .filter({ hasText: /^No request yet$/ })
      .waitFor();
    const peerChat = peer.screen.getByRole('region', 'Room chat');

    await aliceChat.getByRole('textbox', 'Message').fill('Hello from Alice');
    await aliceChat.getByRole('button', 'Send message').click();
    await peerChat
      .getByRole('list', 'Messages')
      .getByRole('listitem')
      .filter({ hasText: 'Alice: Hello from Alice' })
      .waitFor();
    await peerChat.getByRole('textbox', 'Message').fill('Ready to review');
    await peerChat.getByRole('button', 'Send message').click();
    await peerChat
      .getByRole('list', 'Messages')
      .getByRole('listitem')
      .filter({ hasText: 'Bob: Ready to review' })
      .waitFor();
    await aliceChat.getByRole('button', 'Refresh room').click();

    await expect(aliceChat.getByRole('textbox', 'Message')).toHaveValue('');
    await expect(aliceChat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
      'Alice: Hello from Alice',
      'Bob: Ready to review',
    ]);
    await expect(peerChat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
      'Alice: Hello from Alice',
      'Bob: Ready to review',
    ]);
  });

  test('rejects self-approval from the same session even after changing display name', async ({ app, screen }) => {
    await app.open('/practice/collab');
    await joinNewRoom(screen, 'Alice');
    const setup = screen.getByRole('region', 'Room setup');
    const approval = screen.getByRole('region', 'Approval handoff');
    await approval.getByRole('button', 'Request approval').click();
    await approval
      .getByRole('status', 'Approval status')
      .filter({ hasText: /^Pending approval from Alice$/ })
      .waitFor();

    await setup.getByRole('textbox', 'Display name').fill('Bob');
    await approval.getByRole('button', 'Approve request').click();

    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveText(
      'Approver must be a different session',
    );
    await expect(approval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');
  });

  test('completes approval handoff when a second session approves', async ({ app, screen }) => {
    await app.open('/practice/collab');
    const roomId = await joinNewRoom(screen, 'Alice');
    const aliceApproval = screen.getByRole('region', 'Approval handoff');

    await using host = await launch(web(), { app: { url: app.baseUrl } });
    const peer = await host.newSession();
    await peer.app.open(`/practice/collab?room=${encodeURIComponent(roomId)}`);
    const peerSetup = peer.screen.getByRole('region', 'Room setup');
    await peerSetup.getByRole('textbox', 'Display name').fill('Bob');
    await peerSetup.getByRole('button', 'Join room').click();
    const peerApproval = peer.screen.getByRole('region', 'Approval handoff');
    await peerApproval
      .getByRole('status', 'Approval status')
      .filter({ hasText: /^No request yet$/ })
      .waitFor();

    await aliceApproval.getByRole('button', 'Request approval').click();
    await peerApproval
      .getByRole('status', 'Approval status')
      .filter({ hasText: /^Pending approval from Alice$/ })
      .waitFor();
    await peerApproval.getByRole('button', 'Approve request').click();

    await expect(peerApproval.getByRole('status', 'Approval status')).toHaveText('Approved by Bob');
    await expect(aliceApproval.getByRole('status', 'Approval status')).toHaveText('Approved by Bob');
  });

  test('preserves a new draft typed while message send is in flight', async ({ app, browser, screen }) => {
    await app.open('/practice/collab');
    await joinNewRoom(screen, 'Alice');
    const chat = screen.getByRole('region', 'Room chat');
    const messageTextbox = chat.getByRole('textbox', 'Message');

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
  });

  test('continues syncing when room GET takes over 1s', async ({ app, browser, request, screen }) => {
    await app.open('/practice/collab');
    const roomId = await joinNewRoom(screen, 'Alice');
    const approval = screen.getByRole('region', 'Approval handoff');
    await browser.route({ method: 'GET', url: '**/api/practice/rooms/*' }, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1400));
      await route.continue();
    });

    const peerApprovalRes = await request.post(`/api/practice/rooms/${encodeURIComponent(roomId)}/approval`, {
      headers: { 'X-Session-Id': 'peer_slow_poll_session' },
      json: { action: 'request', actor: 'Bob' },
    });
    if (peerApprovalRes.status !== 200) {
      throw new Error(`Expected peer approval request to return 200, got ${peerApprovalRes.status}.`);
    }

    await expect(approval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Bob');
  });

  test('keeps saved messages without a false error when follow-up room GET fails with non-JSON 502', async ({
    app,
    browser,
    screen,
  }) => {
    await app.open('/practice/collab');
    await joinNewRoom(screen, 'Alice');
    const chat = screen.getByRole('region', 'Room chat');
    await browser.route({ method: 'GET', url: '**/api/practice/rooms/*' }, async (route) => {
      await route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' });
    });

    await chat.getByRole('textbox', 'Message').fill('Saved despite follow-up 502');
    await chat.getByRole('button', 'Send message').click();

    await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
      'Alice: Saved despite follow-up 502',
    ]);
    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);
  });

  test('keeps saved approval state without a false error when follow-up room GET fails with non-JSON 502', async ({
    app,
    browser,
    screen,
  }) => {
    await app.open('/practice/collab');
    await joinNewRoom(screen, 'Alice');
    const approval = screen.getByRole('region', 'Approval handoff');
    await browser.route({ method: 'GET', url: '**/api/practice/rooms/*' }, async (route) => {
      await route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' });
    });

    await approval.getByRole('button', 'Request approval').click();

    await expect(approval.getByRole('status', 'Approval status')).toHaveText('Pending approval from Alice');
    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);
  });

  test('wraps 64-emoji and 500-character posts within a 390px mobile viewport without horizontal overflow', async ({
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

    await joinNewRoom(screen, emojiName);
    const setup = screen.getByRole('region', 'Room setup');
    const approval = screen.getByRole('region', 'Approval handoff');
    const chat = screen.getByRole('region', 'Room chat');

    await chat.getByRole('textbox', 'Message').fill(emojiMessage);
    await chat.getByRole('button', 'Send message').click();
    await chat
      .getByRole('list', 'Messages')
      .getByRole('listitem')
      .filter({ hasText: `${emojiName}: ${emojiMessage}` })
      .waitFor();

    await setup.getByRole('textbox', 'Display name').fill(unbrokenName);
    await approval.getByRole('button', 'Request approval').click();
    await approval
      .getByRole('status', 'Approval status')
      .filter({ hasText: `Pending approval from ${unbrokenName}` })
      .waitFor();
    await chat.getByRole('textbox', 'Message').fill(unbrokenMessage);
    await chat.getByRole('button', 'Send message').click();

    await expect(chat.getByRole('list', 'Messages').getByRole('listitem')).toHaveText([
      `${emojiName}: ${emojiMessage}`,
      `${unbrokenName}: ${unbrokenMessage}`,
    ]);
    await expect(approval.getByRole('status', 'Approval status')).toHaveText(
      `Pending approval from ${unbrokenName}`,
    );
    await expect(screen.getByTestId('collab-error').getByRole('alert')).toHaveCount(0);
    await expect
      .poll(() =>
        browser.evaluate(() => ({
          fitsViewport: document.documentElement.clientWidth <= 390,
          noOverflow: document.documentElement.scrollWidth === document.documentElement.clientWidth,
        })),
      )
      .toEqual({ fitsViewport: true, noOverflow: true });
  });
});
