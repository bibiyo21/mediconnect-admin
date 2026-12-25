import { expect, test, type Page, type Route } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi, refunds } from './helpers';
import { type AdminHmo, type Data } from '../tests/contract';

/** Admin increment 7: paged clinic list, rows of the previous filter, and two texts. Synthetic data only. Review n-7: paging while typing. */
/** A made-up success, with its type: `answer<Data<'/path'>>(...)`. */
const answer = <T = never,>(data: NoInfer<T>, meta: object = {}) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data, meta, message: null }) });

/** A server answer the test lets through when it is ready. */
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

type ClinicRow = Data<'/admin/clinics'>[number];
const clinics = Array.from({ length: 101 }, (_, i): ClinicRow => {
  const n = String(i + 1).padStart(3, '0');
  return { id: `01a1ec01-0000-7000-8000-000000000${n}`, name: `Clinic ${n}`, slug: `clinic-${n}`, organization: { id: 'o1', name: 'Santos Medical Group', organization_type: 'CLINIC_GROUP' }, location_count: 1, cities: ['Makati'], status: 'ACTIVE' };
});

test('the 101st clinic can be reached, by paging and by name', async ({ page }) => {
  await mockApi(page);
  const asked: URLSearchParams[] = [];
  await page.route(/\/api\/v1\/admin\/clinics(\?.*)?$/, (r) => {
    const query = new URL(r.request().url()).searchParams;
    asked.push(query);
    const found = clinics.filter((c) => c.name.startsWith(query.get('filter[search]') ?? ''));
    const at = Number(query.get('page') ?? 1);
    return r.fulfill(answer<ClinicRow[]>(found.slice((at - 1) * 25, at * 25), { page: at, per_page: 25, total: found.length, last_page: Math.max(1, Math.ceil(found.length / 25)) }));
  });
  await page.goto('/clinics');
  await expect(page.getByRole('link', { name: 'Clinic 001' })).toBeVisible({ timeout: 60_000 });
  expect(asked[0].get('per_page')).toBe('25');
  const next = page.getByRole('button', { name: 'Next' });
  for (const first of ['026', '051', '076', '101']) {
    await next.click();
    await expect(page.getByRole('link', { name: `Clinic ${first}` })).toBeVisible();
  }
  await expect(next).toBeDisabled();
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);

  await page.getByLabel('Search by name').fill('Clinic 10');
  await expect(page.getByText('2 total · page 1 of 1')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Clinic 101' })).toBeVisible();
  expect(asked.at(-1)!.get('filter[search]')).toBe('Clinic 10');
  await page.getByLabel('Search by name').fill('Nothing');
  await expect(page.getByText('No clinic name starts with that.')).toBeVisible();
});

async function openRefunds(page: Page, later: (route: Route) => Promise<void>) {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    const query = new URL(r.request().url()).searchParams;
    return query.get('status') === 'REQUESTED' && query.get('page') === '1'
      ? r.fulfill(answer<Data<'/admin/refunds'>>(refunds.slice(0, 1), { page: 1, per_page: 25, total: 26, last_page: 2 }))
      : later(r);
  });
  await page.goto('/refunds');
  await expect(page.getByRole('button', { name: 'Approve ₱500.00 refund (0fd001)' })).toBeVisible({ timeout: 60_000 });
}

test('rows of the previous filter stay visible but cannot be acted on', async ({ page }) => {
  const held = gate();
  await openRefunds(page, async (r) => { await held.wait; await r.fulfill(answer<Data<'/admin/refunds'>>([], { page: 1, per_page: 25, total: 0, last_page: 1 })); });
  const approve = page.locator('button[aria-label="Approve ₱500.00 refund (0fd001)"]');
  await page.getByLabel('Show').selectOption('SUCCEEDED');
  await expect(page.getByText('Updating the list. These results are from before your change.')).toBeVisible();
  await expect(approve).toBeVisible();
  // Neither the pointer nor the keyboard reaches them.
  await approve.click({ force: true });
  await approve.focus();
  await expect(approve).not.toBeFocused();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  held.open();
  await expect(page.getByText('No refunds with the status "Refunded".')).toBeVisible();
  await expect(page.getByText('Updating the list.', { exact: false })).toBeHidden();
  await expect(approve).toHaveCount(0);
});

test('paging shows the pending state on the pressed button, which keeps the focus', async ({ page }) => {
  const held = gate();
  await openRefunds(page, async (r) => { await held.wait; await r.fulfill(answer<Data<'/admin/refunds'>>([], { page: 2, per_page: 25, total: 26, last_page: 2 })); });
  const next = page.getByRole('button', { name: 'Next' });
  await next.press('Enter');
  await expect(next).toHaveAttribute('aria-busy', 'true');
  await expect(next).toBeFocused();
  await expect(page.getByRole('button', { name: 'Previous' })).toBeDisabled();
  held.open();
  await expect(page.getByText('26 total · page 2 of 2')).toBeVisible();
  await expect(next).not.toHaveAttribute('aria-busy', 'true');
});

test('a failed filter change does not leave the old rows under the new filter', async ({ page }) => {
  await openRefunds(page, (r) => r.abort());
  await page.getByLabel('Show').selectOption('SUCCEEDED');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await expect(page.locator('button[aria-label="Approve ₱500.00 refund (0fd001)"]')).toHaveCount(0);
});

test('a refused refund that cannot be sent again is not told to send it again', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => r.fulfill(answer<Data<'/admin/refunds'>>([{ ...refunds[2], available_actions: ['MANUAL_RETURN'] }], { page: 1, per_page: 25, total: 1, last_page: 1 })));
  await page.goto('/refunds');
  await expect(page.getByText('It cannot be sent again. Two Finance people can record a return made another way.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /^Record a manual return/ })).toBeVisible();
});

test('an empty member list that may be hidden is not called empty staff', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(answer<Data<'/clinics/{clinicId}/management'>>({
    id: '01a1ec01-0000-7000-8000-00000000c001', name: 'Santos Family Clinic', slug: 'santos', description: null, status: 'ACTIVE',
    organization: { id: 'o1', name: 'Santos Medical Group', legal_name: null, organization_type: 'CLINIC_GROUP' },
    locations: [], holidays: [], members: [], abilities: { update: false, manage_hours: false, manage_staff: false, manage_doctors: false },
  })));
  await page.goto('/clinics/01a1ec01-0000-7000-8000-00000000c001');
  await expect(page.getByText('No staff to show.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('No staff yet.')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

// n-7: for 0.3 s after typing, the page number still belongs to the previous search.
for (const list of [
  { path: '/clinics', url: /\/api\/v1\/admin\/clinics(\?.*)?$/, search: 'Search by name', row: (n: number) => clinics[n] },
  { path: '/hmos', url: /\/api\/v1\/admin\/hmos(\?.*)?$/, search: 'Search by name', row: (n: number): AdminHmo => ({
    id: `h${n}`, canonical_name: `Clinic ${n}`, legal_name: `Clinic ${n} Inc.`, slug: `clinic-${n}`, organization_type: 'HMO', ic_license_number: null, regulatory_status: 'UNKNOWN', verification_status: 'VERIFIED',
    source_reference: null, source_date: null, verified_at: null, is_active: true, status: 'ACTIVE', merged_into_hmo_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }) },
]) {
  test(`${list.path}: a page cannot be turned while the typed search is not yet sent`, async ({ page }) => {
    await mockApi(page);
    const asked: string[] = [];
    await page.route(list.url, (r) => {
      asked.push(new URL(r.request().url()).searchParams.get('page') ?? '1');
      return r.fulfill(answer<(ClinicRow | AdminHmo)[]>(Array.from({ length: 25 }, (_, n) => list.row(n)), { page: 1, per_page: 25, total: 101, last_page: 5 }));
    });
    await page.clock.install();
    await page.goto(list.path);
    const next = page.getByRole('button', { name: 'Next' });
    await expect(next).toBeEnabled({ timeout: 60_000 });
    await page.clock.pauseAt(Date.now() + 60_000);
    await page.getByLabel(list.search).fill('Clinic 10');
    await expect(next).toBeDisabled();
    expect(asked).not.toContain('2');
  });
}
