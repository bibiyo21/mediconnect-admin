import { expect, test, type Page, type Request } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi, refunds } from './helpers';

const FIRST = 'Approve ₱500.00 refund (0fd001)';
const REASON = 'Cancelled inside the free window';
const APPROVE_URL = /\/admin\/refunds\/[^/]+\/approve$/;

const error = (status: number, code: string, message = 'x') =>
  ({ status, contentType: 'application/json', body: JSON.stringify({ success: false, message, errors: {}, code, request_id: null }) });

async function open(page: Page, options: Parameters<typeof mockApi>[1] = {}) {
  await mockApi(page, { roles: ['FINANCE_OFFICER'], ...options });
  await page.goto('/refunds');
  await expect(page.getByRole('button', { name: FIRST })).toBeVisible({ timeout: 60_000 });
}

function decisions(page: Page): Request[] {
  const sent: Request[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/admin\/refunds\//.test(r.url())) sent.push(r); });
  return sent;
}

async function approve(page: Page) {
  await page.getByRole('button', { name: FIRST }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this refund?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  return dialog;
}

test('shows the amount and cancellation context, and honours can_decide', async ({ page }) => {
  await open(page);
  const mine = page.getByRole('region', { name: '₱500.00 refund (0fd001)' });
  for (const text of ['Waiting for approval', 'Schedule conflict', 'Full refund', '(Asia/Manila)']) await expect(mine).toContainText(text);
  const other = page.getByRole('region', { name: '₱250.50 refund (0fd002)' });
  await expect(other).toContainText('Someone else must decide this refund');
  await expect(other.getByRole('button')).toHaveCount(0);
  await expect(other).toContainText('Amount paid₱501.00');
  await expect(other).toContainText('Doctor cancellation refund rate50%');
  await expect(mine).toContainText('Amount paid₱500.00');
  await expect(mine).not.toContainText('refund rate');
  await page.getByRole('button', { name: FIRST }).click();
  await expect(page.getByRole('dialog')).toContainText('₱500.00 of ₱500.00 paid (0fd001)');
});

test('approve: confirm, step-up, one key for both sends', async ({ page }) => {
  await open(page, { stepUpFirst: true });
  const sent = decisions(page);
  await page.getByRole('button', { name: FIRST }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this refund?' });
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  await expect(dialog.getByText('at least 5 characters')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);

  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('6-digit code').fill('123456');
  await stepUp.getByRole('button', { name: 'Verify' }).click();

  await expect(page.getByText('not refunded until the payment provider confirms')).toBeVisible();
  await expect(page.getByRole('button', { name: FIRST })).toHaveCount(0);
  expect(sent).toHaveLength(2);
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
  expect(sent[1].postDataJSON()).toEqual({ reason: REASON });
});

test('reject is confirmed and final; Cancel sends nothing', async ({ page }) => {
  await open(page);
  const sent = decisions(page);
  const button = page.getByRole('button', { name: 'Reject ₱500.00 refund (0fd001)' });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'Reject this refund?' });
  await expect(dialog).toContainText('Rejecting is final');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toHaveLength(0);

  await button.click();
  await dialog.getByLabel('Reason').fill('Cancelled after the start');
  await dialog.getByRole('button', { name: 'Reject refund' }).click();
  await expect(page.getByText('Rejected the ₱500.00 refund')).toBeVisible();
  expect(sent).toHaveLength(1);
});

test('unknown outcome: the retry repeats the same key and body, even after closing the dialog', async ({ page }) => {
  await open(page);
  const sent = decisions(page);
  let calls = 0;
  await page.route(APPROVE_URL, (r) => (++calls === 1 ? r.abort('connectionreset') : calls === 2 ? r.fulfill(error(409, 'IDEMPOTENCY_IN_PROGRESS')) : r.fallback()));

  let dialog = await approve(page);
  await expect(dialog).toContainText('We do not know if your decision went through');
  await expect(dialog.getByLabel('Reason')).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  // Only the same decision can be repeated.
  await expect(page.getByRole('button', { name: 'Reject ₱500.00 refund (0fd001)' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Try approval again' }).click();
  dialog = page.getByRole('dialog', { name: 'Approve this refund?' });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toContainText('We do not know');
  await expect.poll(() => calls).toBe(2);
  await dialog.getByRole('button', { name: 'Try again' }).click();

  await expect(page.getByText('not refunded until the payment provider confirms')).toBeVisible();
  expect(new Set(sent.map((r) => r.headers()['idempotency-key'])).size).toBe(1);
  expect(new Set(sent.map((r) => r.postData())).size).toBe(1);
  expect(sent).toHaveLength(3);
});

test('replayed key after an access change: say it may have succeeded and offer no retry', async ({ page }) => {
  await open(page);
  await page.route(APPROVE_URL, (r) => r.fulfill(error(403, 'IDEMPOTENCY_AUTHORITY_CHANGED')));
  await approve(page);
  await expect(page.getByText('may have gone through')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Try .* again/ })).toHaveCount(0);
});

for (const c of [
  { name: 'already decided', response: error(409, 'INVALID_STATE_TRANSITION', 'This refund was already decided.'), text: 'This refund was already decided.' },
  { name: 'maker-checker refusal', response: error(403, 'FORBIDDEN'), text: 'Someone else must, or your access changed' },
]) {
  test(`${c.name} closes the dialog and explains`, async ({ page }) => {
    await open(page);
    await page.route(APPROVE_URL, (r) => r.fulfill(c.response));
    await approve(page);
    await expect(page.getByText(c.text)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('provider unavailable decides nothing and a later try is a new request', async ({ page }) => {
  await open(page);
  await page.route(APPROVE_URL, (r) => r.fulfill(error(503, 'DEPENDENCY_UNAVAILABLE')));
  const dialog = await approve(page);
  await expect(dialog).toContainText('Nothing was decided');
  const sent = decisions(page);
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(dialog.getByRole('button', { name: 'Approve refund' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('a concurrent change keeps the dialog and drops the key', async ({ page }) => {
  await open(page);
  const sent = decisions(page);
  let calls = 0;
  await page.route(APPROVE_URL, (r) => (++calls === 1 ? r.fulfill(error(409, 'CONCURRENT_MODIFICATION')) : r.fallback()));
  const dialog = await approve(page);
  await expect(dialog).toContainText('Another change to this payment is in progress');
  await expect(dialog.getByLabel('Reason')).not.toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  await expect(page.getByText('not refunded until the payment provider confirms')).toBeVisible();
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('retry after a server error finds it decided: says the earlier request may have done it', async ({ page }) => {
  await open(page);
  let calls = 0;
  await page.route(APPROVE_URL, (r) => r.fulfill(++calls === 1 ? error(500, 'SERVER_ERROR') : error(409, 'INVALID_STATE_TRANSITION', 'This refund was already decided.')));
  const dialog = await approve(page);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Your earlier request may be what changed it')).toBeVisible();
  await expect(page.getByText('not changed by this request')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('an unanswered decision is dropped once a list shows the refund decided', async ({ page }) => {
  await open(page);
  let decidedElsewhere = false;
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    if (!decidedElsewhere) return r.fallback();
    const approved = new URL(r.request().url()).searchParams.get('status') === 'APPROVED';
    const data = approved ? [{ ...refunds[0], status: 'APPROVED', can_decide: false }] : [];
    return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data, meta: { page: 1, per_page: 25, total: data.length, last_page: 1 }, message: null }) });
  });
  await page.route(APPROVE_URL, (r) => r.abort('connectionreset'));
  const dialog = await approve(page);
  await expect(dialog).toContainText('We do not know');
  decidedElsewhere = true;
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  const warning = page.getByText('is not on this page');
  await expect(warning).toBeVisible();
  await page.getByLabel('Status').selectOption('APPROVED');
  await expect(page.getByRole('region', { name: '₱500.00 refund (0fd001)' })).toBeVisible();
  await page.getByLabel('Status').selectOption('REQUESTED');
  await expect(page.getByText('No refunds with the status')).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test('a direct visit without the permission shows why and offers no actions', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => r.fulfill(error(403, 'FORBIDDEN')));
  await page.goto('/refunds');
  await expect(page.getByText('You do not have permission to do this.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Approve|Reject/ })).toHaveCount(0);
});

test('cancellation times follow the clinic time zone', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  const row = { ...refunds[0], cancellation: { cancelled_by: 'CLINIC', reason: 'CLINIC_CLOSED', cancelled_at: '2026-12-01T02:00:00Z', starts_at: '2026-12-05T01:00:00Z', timezone: 'Asia/Tokyo', refund_eligibility: 'FULL' } };
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [row], meta: { page: 1, per_page: 25, total: 1, last_page: 1 }, message: null }) }));
  await page.goto('/refunds');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd001)' });
  await expect(card).toContainText('10:00', { timeout: 60_000 }); // 01:00Z in Tokyo
  await expect(card).toContainText('(Asia/Tokyo)');
});

test('a refund that fails straight after approval is reported as failed', async ({ page }) => {
  await open(page);
  await page.route(APPROVE_URL, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: { ...refunds[0], status: 'FAILED', can_decide: false }, meta: {}, message: null }) }));
  await approve(page);
  await expect(page.getByText('the refund failed')).toBeVisible();
});

test('the failed list says no money was returned; an empty status says so', async ({ page }) => {
  await open(page);
  await page.getByLabel('Status').selectOption('FAILED');
  await expect(page.getByText('No money has been returned.')).toBeVisible();
  await expect(page.getByText('Needs manual review')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.getByLabel('Status').selectOption('SUCCEEDED');
  await expect(page.getByText('No refunds with the status "Refunded".')).toBeVisible();
});

test('a list error can be retried', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  let fail = true;
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => (fail ? r.fulfill(error(500, 'SERVER_ERROR')) : r.fallback()));
  await page.goto('/refunds');
  await expect(page.getByText('Something went wrong on our side')).toBeVisible({ timeout: 60_000 });
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: FIRST })).toBeVisible();
});

test('Refunds is in the navigation only for roles that may approve', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  await page.goto('/audit-logs');
  await expect(page.getByRole('link', { name: 'Audit logs' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Refunds' })).toHaveCount(0);
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.reload();
  await expect(page.getByRole('link', { name: 'Refunds' })).toBeVisible();
});
