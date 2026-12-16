# Todos

サインインせずに todo を追加・完了・削除・絞り込みできる。内容はセッションに保存され、リロードしても残る。

## 含まれる動作

- `todos-add`：追加すると一覧の末尾に出て、残り件数が増える。空のままでは追加されない。
- `todos-complete`：チェックすると残り件数が減る。
- `todos-filter`：All / Active / Completed で表示を絞り込む。
- `todos-delete`：削除すると一覧から消える。
- `todos-persist`：リロード後も同じ内容が出る。

## たどり着き方

- サイドバー "Main" の "Todos"
- Home の "Pages" 一覧にある Todos のカード
- `/todos` を直接開く
- サインインまたは登録に成功した後の移動先（サインインは [billing.md](billing.md) で通る。登録画面は未マップのため [README.md](README.md) 参照）

## verify.mjs での操作

前提：なし（drive ごとに空のセッションで始まる）。

- **3 つの入口から開く。** どこから開いても 0 件で始まる。

  ```js
  const remaining = screen.getByRole('status');
  await app.open('/');
  await screen.getByRole('list', 'Pages').getByRole('link', /^Todos/).click();
  await expect(browser).toHaveURL('/todos');
  await expect(remaining).toHaveText('0 remaining');

  await app.open('/');
  await screen.getByRole('navigation', 'Main').getByRole('link', 'Todos').click();
  await expect(browser).toHaveURL('/todos');
  await expect(remaining).toHaveText('0 remaining');

  await app.open('/todos');
  await expect(remaining).toHaveText('0 remaining');
  ```

- **追加する。** 空の送信では増えず、3 件追加すると入力した順に並ぶ。

  ```js
  const list = screen.getByRole('list', 'Todos');
  const items = list.getByRole('listitem');
  await screen.getByRole('button', 'Add').click();
  for (const title of ['Write the release notes', 'Book the venue', 'Order the badges']) {
    await screen.getByLabel('New todo').fill(title);
    await screen.getByRole('button', 'Add').click();
    await expect(list.getByRole('checkbox', title)).toBeVisible();
  }
  await expect(items).toHaveCount(3);
  await expect(items).toContainText(['Write the release notes', 'Book the venue', 'Order the badges']);
  await expect(remaining).toHaveText('3 remaining');
  await shot('added');
  ```

- **完了にして絞り込む。** Active には未完了の 2 件、Completed には完了した 1 件だけが出る。

  ```js
  const booked = list.getByRole('checkbox', 'Book the venue');
  await booked.check();
  await expect(booked).toBeEnabled();
  await expect(remaining).toHaveText('2 remaining');
  await screen.getByRole('radio', 'Active').check();
  await expect(items).toHaveCount(2);
  await expect(items).toContainText(['Write the release notes', 'Order the badges']);
  await screen.getByRole('radio', 'Completed').check();
  await expect(items).toHaveCount(1);
  await expect(items).toContainText(['Book the venue']);
  await shot('completed-filter');
  await screen.getByRole('radio', 'All').check();
  ```

- **削除してリロードする。** 残した 2 件と完了状態が、画面にも API にも残る。

  ```js
  await items.filter({ hasText: 'Order the badges' }).getByRole('button', 'Delete').click();
  await expect(items).toHaveCount(2);
  await browser.reload();
  await expect(items).toHaveCount(2);
  await expect(items).toContainText(['Write the release notes', 'Book the venue']);
  await expect(list.getByRole('checkbox', 'Book the venue')).toBeChecked();
  await expect(remaining).toHaveText('1 remaining');
  await shot('after-reload');

  const stored = await api('/api/todos');
  expect(stored.body.map(({ title, done }) => ({ title, done }))).toEqual([
    { title: 'Write the release notes', done: false },
    { title: 'Book the venue', done: true },
  ]);
  ```

## つまずきやすい点

- チェックの保存中は `checkbox` が `disabled` になる。有効に戻る前にリロードすると完了が残らない。
- 残り件数は絞り込みの影響を受けない。表示中の件数は `listitem` で数える。
