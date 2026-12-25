# メールでの本人確認

メールアドレスに 6 桁のコードを送り、届いたコードを入力すると確認済みになる。コードは画面には出ず、1 回だけ使える。

## 含まれる動作

- `email-send`：コードを送り、送信先を `status` に出す。`@` の無い宛先は拒否する。
- `email-verify`：送信先とコードの組が合えば確認済みになる。
- `email-reject`：別の宛先、使用済みのコードは拒否する。

## たどり着き方

- サイドバー "Components" の "Email verification"
- Home の "Pages" 一覧にある Email verification のカード
- `/practice/email` を直接開く

## verify.mjs での操作

前提：`doctor` の「メールの送信先が設定されている」が `ok`。`up` が受信サーバーも起動するので、ほかの準備は要らない。

- **3 つの入口から開く。** 送信先が未設定のときに出る案内は出ない。

  ```js
  const heading = screen.getByRole('heading', 'Email verification', { level: 1 });
  const unconfiguredNotice = screen.getByTestId('email-service-mode');
  await app.open('/practice/email');
  await expect(heading).toBeVisible();
  await app.open('/');
  await screen.getByRole('list', 'Pages').getByRole('link', /^Email verification/).click();
  await expect(heading).toBeVisible();
  await app.open('/');
  const [config] = await Promise.all([
    browser.waitForResponse({ method: 'GET', url: '**/api/practice/email/config' }),
    screen.getByRole('navigation', 'Components').getByRole('link', 'Email verification').click(),
  ]);
  expect(config.status).toBe(200);
  expect(await config.json()).toEqual({ configured: true });
  await expect(heading).toBeVisible();
  await expect(unconfiguredNotice).toHaveCount(0);
  ```

- **コードを送る。** 形式が誤った宛先は拒否され、正しい宛先には 6 桁のコードが実際に届く。画面にコードは出ない。

  ```js
  const address = screen.getByRole('form', 'Send code').getByRole('textbox', 'Email');
  const send = screen.getByRole('button', 'Send verification code');
  const alert = screen.getByRole('alert');
  await address.fill('invalid-address');
  await send.click();
  await expect(alert).toHaveText('Email must contain @');

  await address.fill('reader@example.test');
  await send.click();
  await expect(screen.getByRole('status')).toHaveText('Verification code sent to reader@example.test');
  const { code, subject } = await mail('reader@example.test');
  expect(subject).toBe('Your verification code');
  expect(code).toMatch(/^\d{6}$/);
  await expect(screen.getByText(code, { exact: false })).toHaveCount(0);
  await expect(unconfiguredNotice).toHaveCount(0);
  await shot('sent');
  ```

- **別の宛先では確認できない。**

  ```js
  const codeBox = screen.getByRole('textbox', 'Verification code');
  const verify = screen.getByRole('button', 'Verify code');
  await address.fill('other@example.test');
  await codeBox.fill(code);
  await verify.click();
  await expect(alert).toHaveText('Invalid verification code');
  await shot('rejected');
  ```

- **確認する。** 正しい組で確認済みになり、同じコードは二度と使えない。

  ```js
  await address.fill('reader@example.test');
  await verify.click();
  await expect(screen.getByRole('status')).toHaveText('Verified reader@example.test');
  await shot('verified');
  await codeBox.fill(code);
  await verify.click();
  await expect(alert).toHaveText('Invalid verification code');
  ```

## つまずきやすい点

- 公開 URL と、送信先を設定していない `npm run dev` では送信が `503` になる。この機能は検証用サーバーで確かめる。
- コードは画面にも API の応答にも出ない。`mail(宛先)` か、証拠の `mail.jsonl` で読む。
