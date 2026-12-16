import { beforeEach, describe, test } from '@e2e-dev/web';
import { expect, type Locator } from 'e2e';
import { SEED_CONTACTS } from '../../worker/seed';
import type { ContactInput } from '../../worker/types';

if (SEED_CONTACTS.length !== 12) {
  throw new Error(`Expected 12 seeded contacts, got ${SEED_CONTACTS.length}.`);
}

const YANDEX_CONTACTS = SEED_CONTACTS.filter((contact) => contact.email.includes('yandex'));
if (YANDEX_CONTACTS.length <= 1) {
  throw new Error('Expected more than one seeded contact with a yandex email.');
}
const YANDEX_BY_AGE_ASC = [...YANDEX_CONTACTS].sort((left, right) => left.age - right.age);
const YANDEX_BY_AGE_DESC = [...YANDEX_BY_AGE_ASC].reverse();
const YOUNGEST_YANDEX = YANDEX_BY_AGE_ASC[0]!;
const OLDEST_YANDEX = YANDEX_BY_AGE_DESC[0]!;

/** 行が contacts と同じ件数・同じ順に並ぶことを、一意な email で確かめる。 */
async function expectRows(rows: Locator, contacts: ContactInput[]) {
  await expect(rows).toHaveCount(contacts.length);
  await expect(rows).toContainText(contacts.map((contact) => contact.email));
}

describe('smart table', () => {
  beforeEach(async ({ app }) => {
    await app.open('/tables/smart-table');
  });

  test('shows the first 10 seeded contacts on page 1', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');

    await expectRows(rows, SEED_CONTACTS.slice(0, 10));
    await expect(screen.getByTestId('page-summary')).toHaveText('Showing 1–10 of 12');
  });

  test('shows the remaining seeded contacts on page 2', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
    const pagination = screen.getByRole('navigation', 'Pagination');

    await pagination.getByRole('button', 'Next page').click();

    await expectRows(rows, SEED_CONTACTS.slice(10));
    await expect(screen.getByTestId('page-summary')).toHaveText('Showing 11–12 of 12');
    await expect(pagination.getByRole('button', 'Page 2')).toHaveAttribute('aria-current', 'page');
  });

  test('filters contacts by email', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');

    await screen.getByLabel('Filter by Email').fill('yandex');

    await expectRows(rows, YANDEX_CONTACTS);
  });

  test('sorts filtered contacts ascending by age', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
    const sortByAge = screen.getByRole('button', 'Sort by Age');
    const ageHeader = screen.getByRole('columnheader').filter({ has: sortByAge });
    await screen.getByLabel('Filter by Email').fill('yandex');
    // 絞り込み結果が反映されてからソートを実行する（先頭行で反映を待つ）。
    await rows.nth(0).filter({ hasText: YANDEX_CONTACTS[0]!.email }).waitFor();

    await sortByAge.click();

    await expect(ageHeader).toHaveAttribute('aria-sort', 'ascending');
    await expectRows(rows, YANDEX_BY_AGE_ASC);
  });

  test('sorts filtered contacts descending by age on the second click', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
    const sortByAge = screen.getByRole('button', 'Sort by Age');
    const ageHeader = screen.getByRole('columnheader').filter({ has: sortByAge });
    await screen.getByLabel('Filter by Email').fill('yandex');
    await sortByAge.click();
    // 1 回目の昇順ソート完了を先頭行で確認してから 2 回目を押す。
    await rows.nth(0).filter({ hasText: YOUNGEST_YANDEX.email }).waitFor();

    await sortByAge.click();

    await expect(ageHeader).toHaveAttribute('aria-sort', 'descending');
    await expectRows(rows, YANDEX_BY_AGE_DESC);
  });

  test('clears age sorting on the third click', async ({ screen }) => {
    const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
    const sortByAge = screen.getByRole('button', 'Sort by Age');
    const ageHeader = screen.getByRole('columnheader').filter({ has: sortByAge });
    await screen.getByLabel('Filter by Email').fill('yandex');
    await sortByAge.click();
    // 1 回目の昇順ソート完了を先頭行で確認してから 2 回目を押す。
    await rows.nth(0).filter({ hasText: YOUNGEST_YANDEX.email }).waitFor();
    await sortByAge.click();
    // 2 回目の降順ソート完了を先頭行で確認してから 3 回目を押す。
    await rows.nth(0).filter({ hasText: OLDEST_YANDEX.email }).waitFor();

    await sortByAge.click();

    await expect(ageHeader).toHaveAttribute('aria-sort', 'none');
    await expectRows(rows, YANDEX_CONTACTS);
  });
});
