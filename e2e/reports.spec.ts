import { expect, test, type Page, type Route } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi, operationalReport } from './helpers';
import { type Data, type Nullable } from '../tests/contract';

const REPORTS = /\/api\/v1\/admin\/reports(\?.*)?$/;

/** A calendar day in Manila, offset from today. Computed the same way the page does. */
function manilaDay(offsetDays: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });

/** Records each report request's query and answers with `answer`. */
async function recordReports(page: Page, answer: (route: Route, count: number) => void | Promise<void>) {
  const queries: URLSearchParams[] = [];
  await page.route(REPORTS, async (route) => {
    queries.push(new URL(route.request().url()).searchParams);
    await answer(route, queries.length);
  });
  return queries;
}

type Report = Data<'/admin/reports'>;
const ok = (route: Route) => route.fulfill(json(200, { success: true, data: operationalReport satisfies Report, meta: '', message: null }));

test.describe('navigation', () => {
  test('roles that can view reports see the link', async ({ page }) => {
    for (const roles of [['ADMIN'], ['FINANCE_OFFICER'], ['MEDICAL_ADMIN'], ['MODERATOR'], ['CLINIC_MANAGER']]) {
      await mockApi(page, { roles });
      await page.goto('/clinics');
      await expect(page.getByRole('link', { name: 'Reports' })).toBeVisible({ timeout: 60_000 });
    }
  });

  test('roles that cannot view reports do not see the link', async ({ page }) => {
    for (const roles of [['SUPPORT_AGENT'], ['CLINIC_STAFF']]) {
      await mockApi(page, { roles });
      await page.goto('/clinics');
      await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole('link', { name: 'Reports' })).toHaveCount(0);
    }
  });
});

test.describe('period', () => {
  test('opens on the last 30 Manila days, both ends included', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    const queries = await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    expect(queries[0].get('to')).toBe(manilaDay(0));
    expect(queries[0].get('from')).toBe(manilaDay(-29));
    await expect(page.getByLabel('From')).toHaveValue(manilaDay(-29));
  });

  test('refuses an end day before the start day without sending a request', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    const queries = await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('region', { name: 'Bookings by status table' })).toBeVisible({ timeout: 60_000 });
    const before = queries.length;
    await page.getByLabel('From').fill(manilaDay(-5));
    await page.getByLabel('To').fill(manilaDay(-10));
    await page.getByRole('button', { name: 'Show report' }).click();
    await expect(page.getByText('The end day must be on or after the start day.')).toBeVisible();
    expect(queries.length).toBe(before);
  });

  test('refuses more than 92 days and accepts exactly 92', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    const queries = await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('region', { name: 'Bookings by status table' })).toBeVisible({ timeout: 60_000 });
    const before = queries.length;

    await page.getByLabel('From').fill(manilaDay(-92));
    await page.getByLabel('To').fill(manilaDay(0));
    await page.getByRole('button', { name: 'Show report' }).click();
    await expect(page.getByRole('alert').getByText('A report covers at most 92 days.')).toBeVisible();
    expect(queries.length).toBe(before);

    await page.getByLabel('From').fill(manilaDay(-91));
    await page.getByRole('button', { name: 'Show report' }).click();
    await expect.poll(() => queries.length).toBeGreaterThan(before);
    const last = queries[queries.length - 1];
    expect(last.get('from')).toBe(manilaDay(-91));
    expect(last.get('to')).toBe(manilaDay(0));
  });

  test('can be submitted from the keyboard', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    const queries = await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('region', { name: 'Bookings by status table' })).toBeVisible({ timeout: 60_000 });
    const before = queries.length;
    await page.getByLabel('From').fill(manilaDay(-6));
    await page.getByRole('button', { name: 'Show report' }).focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => queries.length).toBeGreaterThan(before);
    expect(queries[queries.length - 1].get('from')).toBe(manilaDay(-6));
  });
});

test.describe('content', () => {
  test('shows booking counts and gross money with a clear label', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('region', { name: 'Bookings by status table' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('cell', { name: 'Completed', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '6', exact: true })).toBeVisible();

    await expect(page.getByRole('region', { name: 'Captured payments table' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '₱12,345.00' })).toBeVisible();
    await expect(page.getByText(/This is not net revenue/).first()).toBeVisible();

    await expect(page.getByRole('region', { name: 'Refunds by state table' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Refunded', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Rejected', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '₱800.00' })).toBeVisible();

    const outside = page.getByRole('region', { name: 'Not in the books table' });
    await expect(outside.getByRole('cell', { name: '₱450.00' })).toBeVisible();
    await expect(outside.getByRole('cell', { name: '500, no currency named' })).toBeVisible();
    await expect(outside.getByRole('cell', { name: 'Not named', exact: true })).toBeVisible();
    await expect(outside.getByRole('cell', { name: "700 XX (in the currency's smallest unit)" })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
  });

  test('hides money when the API withholds it', async ({ page }) => {
    await mockApi(page, { roles: ['MEDICAL_ADMIN'] });
    await recordReports(page, (route) => route.fulfill(json(200, {
      success: true, data: { ...operationalReport, money: null } satisfies Nullable<Report, 'money'>, meta: '', message: null,
    })));
    await page.goto('/reports');
    await expect(page.getByText('Amounts are not shown for your role.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Captured payments table' })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Refunds by state table' })).toHaveCount(0);
    await expect(page.getByText('₱')).toHaveCount(0);
  });

  test('empty period says so in each section', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    await recordReports(page, (route) => route.fulfill(json(200, {
      success: true,
      data: {
        ...operationalReport,
        bookings: { ...operationalReport.bookings, total: 0, reached_confirmed: 0, by_status: Object.fromEntries(Object.keys(operationalReport.bookings.by_status).map((k) => [k, 0])) as Report['bookings']['by_status'] },
        money: { captured: [], refunds: [], clinic_payments: [], outside_books: [] },
      } satisfies Report,
      meta: '', message: null,
    })));
    await page.goto('/reports');
    await expect(page.getByText('No bookings were made in this period.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('No payments were captured in this period.')).toBeVisible();
    await expect(page.getByText('No refunds were requested in this period.')).toBeVisible();
    await expect(page.getByText('No clinic payments were recorded in this period.')).toBeVisible();
    await expect(page.getByText("No refunds requested in this period differ from the payment provider's statement.")).toBeVisible();
  });

  test('a 403 says the role cannot view reports and offers no retry', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    await recordReports(page, (route) => route.fulfill(json(403, { success: false, message: 'Forbidden.', errors: {}, code: 'FORBIDDEN', request_id: null })));
    await page.goto('/reports');
    await expect(page.getByText('You do not have permission to view reports.')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  });

  test('a server error can be retried', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    let failing = true;
    await recordReports(page, (route) => (failing
      ? route.fulfill(json(500, { success: false, message: 'Server error', errors: {}, code: 'SERVER_ERROR', request_id: null }))
      : ok(route)));
    await page.goto('/reports');
    await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible({ timeout: 60_000 });
    failing = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('region', { name: 'Bookings by status table' })).toBeVisible();
  });

  test('a rate limit says to wait', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    await recordReports(page, (route) => route.fulfill(json(429, { message: 'Too Many Attempts.' })));
    await page.goto('/reports');
    await expect(page.getByText('Too many report requests. Wait a minute, then try again.')).toBeVisible({ timeout: 60_000 });
  });
});

test.describe('accessibility and layout', () => {
  test('the loaded report has no detectable WCAG 2.2 AA violations and no horizontal scroll', async ({ page }) => {
    await mockApi(page, { roles: ['ADMIN'] });
    await recordReports(page, ok);
    await page.goto('/reports');
    await expect(page.getByRole('region', { name: 'Refunds by state table' })).toBeVisible({ timeout: 60_000 });
    await expectNoHorizontalScroll(page);
    expect(await axeViolations(page)).toEqual([]);
  });
});
