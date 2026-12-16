import { beforeEach, describe, test } from '@e2e-dev/web';
import { expect, type Screen } from 'e2e';

const firstTodo = 'Write the release notes';
const secondTodo = 'Book the venue';

async function addTodo(screen: Screen, title: string) {
  await screen.getByLabel('New todo').fill(title);
  await screen.getByRole('button', 'Add').click();
  await screen.getByRole('list', 'Todos').getByRole('checkbox', title).waitFor();
}

describe('todos', () => {
  beforeEach(async ({ app }) => {
    await app.open('/todos');
  });

  test('starts with an empty todo list', async ({ screen }) => {
    const list = screen.getByRole('list', 'Todos');

    await expect(list.getByRole('listitem')).toHaveCount(0);
    await expect(screen.getByRole('status')).toHaveText('0 remaining');
  });

  test('adds todos to the list', async ({ screen }) => {
    const list = screen.getByRole('list', 'Todos');

    await addTodo(screen, firstTodo);
    await addTodo(screen, secondTodo);

    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('checkbox', firstTodo)).not.toBeChecked();
    await expect(list.getByRole('checkbox', secondTodo)).not.toBeChecked();
    await expect(screen.getByRole('status')).toHaveText('2 remaining');
  });

  test('marks the second todo as done without changing the first', async ({ screen }) => {
    const list = screen.getByRole('list', 'Todos');
    const first = list.getByRole('checkbox', firstTodo);
    const second = list.getByRole('checkbox', secondTodo);
    await addTodo(screen, firstTodo);
    await addTodo(screen, secondTodo);

    await second.check();

    await expect(second).toBeChecked();
    await expect(second).toBeEnabled();
    await expect(first).not.toBeChecked();
    await expect(screen.getByRole('status')).toHaveText('1 remaining');
  });

  test('deletes the second todo without changing the first', async ({ screen }) => {
    const list = screen.getByRole('list', 'Todos');
    await addTodo(screen, firstTodo);
    await addTodo(screen, secondTodo);

    await list.getByRole('listitem').filter({ hasText: secondTodo }).getByRole('button', 'Delete').click();

    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('checkbox', secondTodo)).toHaveCount(0);
    await expect(list.getByRole('checkbox', firstTodo)).toBeVisible();
    await expect(list.getByRole('checkbox', firstTodo)).not.toBeChecked();
    await expect(screen.getByRole('status')).toHaveText('1 remaining');
  });

  test('keeps a completed todo checked after a reload', async ({ browser, screen }) => {
    const list = screen.getByRole('list', 'Todos');
    await addTodo(screen, firstTodo);
    await addTodo(screen, secondTodo);
    await list.getByRole('checkbox', secondTodo).check();
    // 保存中は disabled になる。保存が終わる前にリロードすると完了が残らない。
    await list.getByRole('checkbox', secondTodo, { checked: true, disabled: false }).waitFor();

    await browser.reload();

    await expect(list.getByRole('listitem')).toHaveCount(2);
    await expect(list.getByRole('checkbox', firstTodo)).not.toBeChecked();
    await expect(list.getByRole('checkbox', secondTodo)).toBeChecked();
    await expect(screen.getByRole('status')).toHaveText('1 remaining');
  });

  test('keeps a deleted todo removed after a reload', async ({ browser, screen }) => {
    const list = screen.getByRole('list', 'Todos');
    await addTodo(screen, firstTodo);
    await addTodo(screen, secondTodo);
    await list.getByRole('listitem').filter({ hasText: secondTodo }).getByRole('button', 'Delete').click();
    await screen.getByRole('status').filter({ hasText: /^1 remaining$/ }).waitFor();

    await browser.reload();

    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list.getByRole('checkbox', secondTodo)).toHaveCount(0);
    await expect(list.getByRole('checkbox', firstTodo)).toBeVisible();
    await expect(list.getByRole('checkbox', firstTodo)).not.toBeChecked();
    await expect(screen.getByRole('status')).toHaveText('1 remaining');
  });
});
