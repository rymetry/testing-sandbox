import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('adds, completes, and deletes todos, and keeps them after a reload', async ({ app, screen, browser }) => {
  await app.open('/todos');
  const list = screen.getByRole('list', 'Todos');
  const remaining = screen.getByRole('status');
  await expect(list.getByRole('listitem')).toHaveCount(0);
  await expect(remaining).toHaveText('0 remaining');

  for (const title of ['Write the release notes', 'Book the venue', 'Order the badges']) {
    await screen.getByLabel('New todo').fill(title);
    await screen.getByRole('button', 'Add').click();
    await expect(list.getByRole('checkbox', title)).toBeVisible();
  }
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(remaining).toHaveText('3 remaining');

  const booked = list.getByRole('checkbox', 'Book the venue');
  await booked.check();
  await expect(remaining).toHaveText('2 remaining');
  // 保存中は disabled になる。保存が終わる前にリロードすると完了が残らない。
  await expect(booked).toBeEnabled();

  await list.getByRole('listitem').filter({ hasText: 'Order the badges' }).getByRole('button', 'Delete').click();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(remaining).toHaveText('1 remaining');

  await browser.reload();
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await expect(list.getByRole('checkbox', 'Write the release notes')).toBeChecked({ checked: false });
  await expect(list.getByRole('checkbox', 'Book the venue')).toBeChecked();
  await expect(remaining).toHaveText('1 remaining');
});
