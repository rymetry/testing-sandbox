# 共有ルーム

別々のブラウザの 2 人が同じルームに入り、チャットと承認の受け渡しをする。相手の操作はリロードなしで反映される。

## 含まれる動作

- `room-join`：ルームを作って参加し、相手は `?room=` 付きの URL から参加する。
- `room-chat`：片方の投稿がもう片方に出る。
- `room-approval`：申請した本人は承認できず、相手が承認すると両方に反映される。

## たどり着き方

- サイドバー "Components" の "Shared room"
- Home の "Pages" 一覧にある Shared room のカード
- `/practice/collab` を直接開く
- ルーム ID 付きの `/practice/collab?room=<id>` を開く

## verify.mjs での操作

前提：なし。2 人目は `peer()` で開く。`peer()` は別のブラウザなので、セッションも別になる。

- **3 つの入口から開いて参加する。** 1 人目が作ったルームに、2 人目が URL から入る。

  ```js
  const room = (screen) => ({
    setup: screen.getByRole('region', 'Room setup'),
    approval: screen.getByRole('region', 'Approval handoff'),
    approvalStatus: screen.getByRole('status', 'Approval status'),
    chat: screen.getByRole('region', 'Room chat'),
    messages: screen.getByRole('list', 'Messages').getByRole('listitem'),
  });
  const alice = room(screen);
  await app.open('/practice/collab');
  await expect(alice.setup).toBeVisible();
  await app.open('/');
  await screen.getByRole('list', 'Pages').getByRole('link', /^Shared room/).click();
  await expect(alice.setup).toBeVisible();
  await app.open('/');
  await screen.getByRole('navigation', 'Components').getByRole('link', 'Shared room').click();
  await alice.setup.getByRole('button', 'Generate room').click();
  await alice.setup.getByRole('textbox', 'Display name').fill('Alice');
  await alice.setup.getByRole('button', 'Join room').click();
  await expect(alice.approvalStatus).toHaveText('No request yet');
  const roomId = await alice.setup.getByRole('textbox', 'Room ID').inputValue();

  const second = await peer();
  const bob = room(second.screen);
  await second.app.open(`/practice/collab?room=${roomId}`);
  await bob.setup.getByRole('textbox', 'Display name').fill('Bob');
  await bob.setup.getByRole('button', 'Join room').click();
  await expect(bob.approvalStatus).toHaveText('No request yet');
  ```

- **チャットする。** 互いの投稿が、リロードなしで両方に同じ順で出る。

  ```js
  await alice.chat.getByRole('textbox', 'Message').fill('Hello from Alice');
  await alice.chat.getByRole('button', 'Send message').click();
  await expect(bob.messages).toHaveText(['Alice: Hello from Alice']);
  await bob.chat.getByRole('textbox', 'Message').fill('Ready to review');
  await bob.chat.getByRole('button', 'Send message').click();
  await expect(bob.messages).toHaveText(['Alice: Hello from Alice', 'Bob: Ready to review']);
  await expect(alice.messages).toHaveText(['Alice: Hello from Alice', 'Bob: Ready to review']);
  await shot('chat');
  ```

- **承認を受け渡す。** 申請した本人の承認は拒否され、2 人目の承認が両方に出る。

  ```js
  await alice.approval.getByRole('button', 'Request approval').click();
  await expect(bob.approvalStatus).toHaveText('Pending approval from Alice');
  await second.shot('pending');
  await alice.approval.getByRole('button', 'Approve request').click();
  await expect(screen.getByRole('alert')).toHaveText('Approver must be a different session');
  await expect(alice.approvalStatus).toHaveText('Pending approval from Alice');
  await bob.approval.getByRole('button', 'Approve request').click();
  await expect(bob.approvalStatus).toHaveText('Approved by Bob');
  await expect(alice.approvalStatus).toHaveText('Approved by Bob');
  await shot('approved');

  const stored = await api(`/api/practice/rooms/${roomId}`);
  expect(stored.body.approval).toEqual({ state: 'approved', requester: 'Alice', approver: 'Bob', canApprove: false });
  ```

## つまずきやすい点

- 相手の操作は 1 秒ごとの自動更新で届く。固定時間で待たず、`expect` の再試行で待つ。
- `browser.newTab()` は同じ cookie を使うので 2 人目にならない。必ず `peer()` を使う。
- ルームはセッションではなくルーム ID に紐づく。"Reset session" では消えない。
