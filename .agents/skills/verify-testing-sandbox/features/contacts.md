# 連絡先の表

Smart table で連絡先を追加・編集・削除し、絞り込み・並べ替え・ページ送りで探せる。同じデータを CSV でダウンロードできる。

## 含まれる動作

- `contacts-browse`：シード済みの 12 件を 1 ページ 10 件で表示し、ページを送る。
- `contacts-find`：列ごとに絞り込み、並べ替える。
- `contacts-add`：新しい行を作り、その行があるページへ移る。
- `contacts-edit`：行をその場で編集する。
- `contacts-delete`：確認ダイアログを経て削除する。Cancel では消えない。
- `contacts-csv`：表と同じ内容を CSV でダウンロードする。

## たどり着き方

- 表：サイドバー "Components" の "Smart table"、Home の "Pages" のカード、`/tables/smart-table` を直接開く
- CSV：サイドバー "Components" の "Files" にある "Download contacts (CSV)"

## verify.mjs での操作

前提：なし（連絡先は初回アクセスでシードされる）。

- **3 つの入口から開いてページを送る。**

  ```js
  const summary = screen.getByTestId('page-summary');
  const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
  const components = screen.getByRole('navigation', 'Components');
  await app.open('/tables/smart-table');
  await expect(summary).toHaveText('Showing 1–10 of 12');
  await app.open('/');
  await screen.getByRole('list', 'Pages').getByRole('link', /^Smart table/).click();
  await expect(summary).toHaveText('Showing 1–10 of 12');
  await app.open('/');
  await components.getByRole('link', 'Smart table').click();
  await expect(summary).toHaveText('Showing 1–10 of 12');
  await screen.getByRole('button', 'Next page').click();
  await expect(rows).toHaveCount(2);
  await expect(summary).toHaveText('Showing 11–12 of 12');
  ```

- **絞り込んで並べ替える。** yandex の 4 件が年齢の昇順に並び、解除すると 12 件に戻る。

  ```js
  await screen.getByLabel('Filter by Email').fill('yandex');
  await screen.getByRole('button', 'Sort by Age').click();
  await expect(rows).toHaveCount(4);
  await expect(rows).toContainText(['jack@yandex.ru', 'barbara@yandex.ru', 'fat@yandex.ru', 'karen@yandex.ru']);
  await shot('filtered-and-sorted');
  await screen.getByRole('button', 'Clear filters').click();
  await expect(summary).toHaveText('Showing 1–10 of 12');
  ```

- **追加する。** 年齢が空なら拒否され、埋めると 13 件になる。

  ```js
  await screen.getByRole('button', 'Add new').click();
  const editor = screen.getByTestId('new-contact-row');
  await editor.getByLabel('First name').fill('Grace');
  await editor.getByLabel('Last name').fill('Hopper');
  await editor.getByLabel('Username').fill('@grace');
  await editor.getByLabel('Email').fill('grace@example.com');
  await editor.getByRole('button', 'Create').click();
  await expect(screen.getByRole('alert')).toHaveText('Age is required');
  await editor.getByLabel('Age').fill('85');
  await editor.getByRole('button', 'Create').click();
  const grace = rows.filter({ hasText: 'grace@example.com' });
  await expect(grace).toContainText('85');
  await expect(summary).toContainText('of 13');
  await shot('added');
  ```

- **編集する。** 変えた列だけが変わる。

  ```js
  await grace.getByRole('button', 'Edit').click();
  const editing = screen.getByTestId('edit-contact-row');
  await editing.getByLabel('Last name').fill('Murray');
  await editing.getByRole('button', 'Save').click();
  await expect(grace).toContainText('Murray');
  ```

- **削除する。** Cancel では残り、Confirm で 1 件だけ消える。

  ```js
  await screen.getByLabel('Filter by Email').fill('twitter');
  const larry = rows.filter({ hasText: 'twitter@outlook.com' });
  const dialog = screen.getByRole('dialog', 'Delete this contact?');
  await larry.getByRole('button', 'Delete').click();
  await dialog.getByRole('button', 'Cancel').click();
  await expect(dialog).toBeHidden();
  await expect(larry).toHaveCount(1);
  await larry.getByRole('button', 'Delete').click();
  await shot('delete-dialog');
  await dialog.getByRole('button', 'Confirm').click();
  await expect(larry).toHaveCount(0);
  await screen.getByRole('button', 'Clear filters').click();
  await expect(summary).toContainText('of 12');
  await shot('deleted');
  ```

- **保存された内容を CSV で確かめる。** 追加・編集・削除の結果がすべて出る。

  ```js
  await components.getByRole('link', 'Files').click();
  const csv = await download(() => screen.getByRole('link', 'Download contacts (CSV)').click());
  expect(csv).toContain('Grace,Murray,@grace,grace@example.com,85');
  expect(csv).not.toContain('twitter@outlook.com');
  expect(csv.trim().split('\n')).toHaveLength(13);
  ```

## つまずきやすい点

- `page-summary` の範囲は `–`（en dash）でつなぐ。
- 追加・編集の後は、その行があるページへ自動で移る。件数は 1 ページ目の行数ではなく `page-summary` で見る。
- CSV の行数にはヘッダーの 1 行が含まれる。
