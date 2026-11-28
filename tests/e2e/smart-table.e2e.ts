import { test } from '@e2e-dev/web';
import { expect, type Locator } from 'e2e';
import type { ContactInput } from '../../worker/types';
import { SEED_CONTACTS } from '../../worker/seed';

/** 行が contacts と同じ件数・同じ順に並ぶことを、一意な email で確かめる。 */
async function expectRows(rows: Locator, contacts: ContactInput[]) {
  await expect(rows).toHaveCount(contacts.length);
  await expect(rows).toContainText(contacts.map((contact) => contact.email));
}

test('shows the 12 seed contacts 10 per page', async ({ app, screen }) => {
  expect(SEED_CONTACTS).toHaveLength(12);
  await app.open('/tables/smart-table');
  const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');
  await expectRows(rows, SEED_CONTACTS.slice(0, 10));
  await expect(screen.getByTestId('page-summary')).toHaveText('Showing 1–10 of 12');

  const pagination = screen.getByRole('navigation', 'Pagination');
  await pagination.getByRole('button', 'Next page').click();
  await expectRows(rows, SEED_CONTACTS.slice(10));
  await expect(screen.getByTestId('page-summary')).toHaveText('Showing 11–12 of 12');
  await expect(pagination.getByRole('button', 'Page 2')).toHaveAttribute('aria-current', 'page');
});

test('filters by a column and sorts by age with aria-sort', async ({ app, screen }) => {
  const matching = SEED_CONTACTS.filter((contact) => contact.email.includes('yandex'));
  expect(matching.length).toBeGreaterThan(1);
  const byAge = [...matching].sort((left, right) => left.age - right.age);
  await app.open('/tables/smart-table');
  const rows = screen.getByRole('table', 'Contacts').getByTestId('contact-row');

  await screen.getByLabel('Filter by Email').fill('yandex');
  await expectRows(rows, matching);

  const sortByAge = screen.getByRole('button', 'Sort by Age');
  const ageHeader = screen.getByRole('columnheader').filter({ has: sortByAge });
  await sortByAge.click();
  await expect(ageHeader).toHaveAttribute('aria-sort', 'ascending');
  await expectRows(rows, byAge);

  await sortByAge.click();
  await expect(ageHeader).toHaveAttribute('aria-sort', 'descending');
  await expectRows(rows, [...byAge].reverse());

  await sortByAge.click();
  await expect(ageHeader).toHaveAttribute('aria-sort', 'none');
  await expectRows(rows, matching);
});
