# サインインとプラン変更

サインインした人だけが Billing を開け、確認ダイアログを経て Free から Pro に変えられる。プランはセッションに保存され、請求書 PDF にも反映される。

## 含まれる動作

- `sign-in`：正しい組み合わせでサインインし、`/todos` へ移る。誤ったパスワードは拒否される。
- `billing-guard`：未サインインで Billing を開くと `/login` へ移る。
- `billing-upgrade`：ダイアログの Confirm で Pro になる。Cancel では変わらない。
- `billing-invoice`：請求書 PDF にユーザー名とプランが出る。
- `sign-out`：サインアウトすると Home へ移り、Billing は再び `/login` へ移る。

## たどり着き方

- サインイン：トップバーの "Sign in"、未サインインで Billing を開いたときの移動、`/login` を直接開く
- Billing：サイドバー "Main" の "Billing"、Home の "Pages" のカード、`/settings/billing` を直接開く
- 請求書：サイドバー "Components" の "Files" にある "Download invoice (PDF)"

## verify.mjs での操作

前提：なし。サインインにはシード済みの公開アカウント `alice` / `password123` を使う。

- **未サインインでは開けない。** 3 つの入口のどれでも `/login` へ移る。

  ```js
  const mainNav = screen.getByRole('navigation', 'Main');
  await app.open('/settings/billing');
  await expect(browser).toHaveURL('/login');
  await app.open('/');
  await screen.getByRole('list', 'Pages').getByRole('link', /^Billing/).click();
  await expect(browser).toHaveURL('/login');
  await app.open('/');
  await mainNav.getByRole('link', 'Billing').click();
  await expect(browser).toHaveURL('/login');
  ```

- **サインインする。** `/login` を直接開いてもトップバーから開いても同じ画面になり、誤ったパスワードでは `alert` が出てサインインされず、正しいパスワードで `/todos` へ移る。

  ```js
  await app.open('/login');
  await expect(screen.getByRole('heading', 'Sign in', { level: 1 })).toBeVisible();
  await app.open('/');
  await screen.getByRole('link', 'Sign in').click();
  await screen.getByLabel('Username').fill('alice');
  await screen.getByLabel('Password').fill('wrong-password');
  await screen.getByRole('button', 'Sign in').click();
  await expect(screen.getByRole('alert')).toHaveText('Invalid username or password');
  expect((await api('/api/me')).body).toEqual({ username: null });
  await shot('rejected');

  await screen.getByLabel('Password').fill('password123');
  await screen.getByRole('button', 'Sign in').click();
  await expect(browser).toHaveURL('/todos');
  await expect(screen.getByText('Signed in as alice')).toBeVisible();
  ```

- **プランを変える。** Cancel では Free のまま、Confirm で Pro になって Upgrade ボタンが消える。

  ```js
  await mainNav.getByRole('link', 'Billing').click();
  const plan = screen.getByRole('status');
  const dialog = screen.getByRole('dialog', 'Upgrade to Pro?');
  await expect(plan).toHaveText('Current plan: Free');
  await screen.getByRole('button', 'Upgrade to Pro').click();
  await shot('dialog');
  await dialog.getByRole('button', 'Cancel').click();
  await expect(dialog).toBeHidden();
  await expect(plan).toHaveText('Current plan: Free');
  expect((await api('/api/billing')).body).toEqual({ plan: 'Free' });

  await screen.getByRole('button', 'Upgrade to Pro').click();
  await dialog.getByRole('button', 'Confirm').click();
  await expect(plan).toHaveText('Current plan: Pro');
  await expect(screen.getByRole('button', 'Upgrade to Pro')).toBeHidden();
  ```

- **保存されたことを確かめる。** リロード後の画面と、別の機能である請求書 PDF の両方が Pro になる。

  ```js
  await browser.reload();
  await expect(plan).toHaveText('Current plan: Pro');
  await shot('pro-after-reload');

  await screen.getByRole('navigation', 'Components').getByRole('link', 'Files').click();
  const pdf = await download(() => screen.getByRole('link', 'Download invoice (PDF)').click());
  expect(pdf).toContain('Invoice for alice');
  expect(pdf).toContain('Plan: Pro');
  ```

- **サインアウトする。** Home へ移り、Billing は再び `/login` へ移る。

  ```js
  await screen.getByRole('button', 'Sign out').click();
  await expect(browser).toHaveURL('/');
  await mainNav.getByRole('link', 'Billing').click();
  await expect(browser).toHaveURL('/login');
  await shot('signed-out');
  ```

## つまずきやすい点

- `/login` ではトップバーの `link` "Sign in" とフォームの `button` "Sign in" が同時に出る。role で区別する。
- サインアウトしてもプランは戻らない。Free から始めるには新しいセッション（次の drive）か、Home の "Reset session" を使う。
