import { expect, test, type Page, type Request } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi, refunds } from './helpers';
import { type Data, type Schema } from '../tests/contract';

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
    const data: Refund[] = approved ? [{ ...refunds[0], status: 'APPROVED', can_decide: false }] : [];
    return r.fulfill(answer<Refunds>(data, { page: 1, per_page: 25, total: data.length, last_page: 1 }));
  });
  await page.route(APPROVE_URL, (r) => r.abort('connectionreset'));
  const dialog = await approve(page);
  await expect(dialog).toContainText('We do not know');
  decidedElsewhere = true;
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  const warning = page.getByText('is not on this page');
  await expect(warning).toBeVisible();
  await page.getByLabel('Show').selectOption('APPROVED');
  await expect(page.getByRole('region', { name: '₱500.00 refund (0fd001)' })).toBeVisible();
  await page.getByLabel('Show').selectOption('REQUESTED');
  await expect(page.getByText('No refunds with the status')).toBeVisible();
  await expect(warning).toHaveCount(0);
});

test('a missed visit is named, and a waived reservation fee explains the amounts', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  const amount_waived = { amount: 20_000, currency: 'PHP' };
  const rows: Refund[] = [
    { ...refunds[0], reason_code: 'PATIENT_NO_SHOW', cancellation: null, fee_waiver: { source: 'STAFF', reason_code: 'ONLINE_PAYMENT_NOT_POSSIBLE', amount_waived } },
    { ...refunds[1], reason_code: 'PATIENT_NO_SHOW', refund_percent: null, cancellation: null, fee_waiver: { source: 'POLICY', reason_code: 'FOLLOW_UP', amount_waived } },
  ];
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => r.fulfill(answer<Refunds>(rows, { page: 1, per_page: 25, total: 2, last_page: 1 })));
  await page.goto('/refunds');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd001)' });
  await expect(card).toContainText('Why a refundMissed visit', { timeout: 60_000 });
  await expect(card).toContainText('Reservation fee waived₱200.00. By a clinic manager: The patient cannot pay online');
  const other = page.getByRole('region', { name: '₱250.50 refund (0fd002)' });
  await expect(other).toContainText('Reservation fee waived₱200.00. By the clinic’s follow-up rule');
  await expect(other).toContainText('Someone else must decide this refund');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await expectNoHorizontalScroll(page);

  await page.getByRole('button', { name: 'Reject ₱500.00 refund (0fd001)' }).click();
  await expect(page.getByRole('dialog')).toContainText('No money is returned for this missed visit.');
  await expect(page.getByRole('dialog')).not.toContainText('cancellation');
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
  const row: Refund = { ...refunds[0], cancellation: { cancelled_by: 'CLINIC', reason: 'CLINIC_CLOSED', cancelled_at: '2026-12-01T02:00:00Z', starts_at: '2026-12-05T01:00:00Z', timezone: 'Asia/Tokyo', refund_eligibility: 'FULL' } };
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => r.fulfill(answer<Refunds>([row], { page: 1, per_page: 25, total: 1, last_page: 1 })));
  await page.goto('/refunds');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd001)' });
  await expect(card).toContainText('10:00', { timeout: 60_000 }); // 01:00Z in Tokyo
  await expect(card).toContainText('(Asia/Tokyo)');
});

test('a refund that fails straight after approval is reported as failed', async ({ page }) => {
  await open(page);
  await page.route(APPROVE_URL, (r) => r.fulfill(answer<Decided>({ ...refunds[0], status: 'FAILED', can_decide: false })));
  await approve(page);
  await expect(page.getByText('the refund failed')).toBeVisible();
});

test('the failed list says no money was returned; an empty status says so', async ({ page }) => {
  await open(page);
  await page.getByLabel('Show').selectOption('FAILED');
  await expect(page.getByText('No money has been returned.')).toBeVisible();
  await expect(page.getByText('Needs manual review')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.getByLabel('Show').selectOption('SUCCEEDED');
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

// Money set aside for Finance (D-10d): a wrong amount or a charge that was not due.
const peso = (amount: number) => ({ amount, currency: 'PHP' });
type Refund = Schema<'RefundResource'>;
type Refunds = Data<'/admin/refunds'>;
type Decided = Data<'/admin/refunds/{refundId}/approve', 'post'>;
const setAside = (extra: Partial<Refund>): Refund => ({ ...refunds[0], reason_code: 'SERVICE_ISSUE', cancellation: null, requested_by: null, ...extra });
const WRONG = setAside({ system_note: 'AMOUNT_MISMATCH', amount: peso(45_000), captured_amount: peso(45_000), expected_amount: peso(50_000) });
const SECOND = setAside({ id: '01a1ee01-0000-7000-8000-0000000fd004', system_note: 'DUPLICATE_PAYMENT' });
const ZERO = setAside({ id: '01a1ee01-0000-7000-8000-0000000fd005', system_note: 'AMOUNT_MISMATCH', amount: peso(0), captured_amount: peso(0), expected_amount: peso(50_000), can_decide: false });
const CANCELLED = setAside({ id: '01a1ee01-0000-7000-8000-0000000fd006', system_note: null, reason_code: 'PAYMENT_CANCELLED_BY_PAYER', status: 'SUCCEEDED', can_decide: false });

async function openSetAside(page: Page) {
  await mockApi(page, { roles: ['FINANCE_OFFICER'], stepUpFirst: true });
  let rows: Refund[] = [WRONG, SECOND, ZERO, CANCELLED];
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    const status = new URL(r.request().url()).searchParams.get('status') ?? 'REQUESTED';
    const data = rows.filter((x) => x.status === status);
    return r.fulfill(answer<Refunds>(data, { page: 1, per_page: 25, total: data.length, last_page: 1 }));
  });
  // Stands in for the decision: only the step-up refusal comes first, then the server's answer.
  let steppedUp = false;
  await page.route(/\/api\/v1\/admin\/refunds\/[^/]+\/(approve|reject)$/, (r) => {
    if (!steppedUp) { steppedUp = true; return r.fulfill(error(403, 'STEP_UP_REQUIRED')); }
    const [, id, action] = r.request().url().match(/refunds\/([^/]+)\/(approve|reject)$/)!;
    const { reason } = r.request().postDataJSON() as { reason: string };
    const updated: Refund = { ...rows.find((x) => x.id === id)!, decision_note: reason, ...(action === 'approve' ? { status: 'APPROVED' as const, can_decide: false } : { needs_review_at: '2026-12-23T03:00:00Z' }) };
    rows = rows.map((x) => (x.id === id ? updated : x));
    return r.fulfill(answer<Decided>(updated));
  });
  await page.goto('/refunds');
  await expect(page.getByRole('button', { name: 'Approve ₱450.00 refund (0fd001)' })).toBeVisible({ timeout: 60_000 });
}

async function verify(page: Page) {
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('6-digit code').fill('123456');
  await stepUp.getByRole('button', { name: 'Verify' }).click();
}

test('set-aside money shows received and expected apart, and a zero entry says why nobody can decide', async ({ page }) => {
  await openSetAside(page);
  const wrong = page.getByRole('region', { name: '₱450.00 refund (0fd001)' });
  for (const text of ['Wrong amount received', 'Amount received₱450.00', 'Amount expected₱500.00']) await expect(wrong).toContainText(text);
  await expect(page.getByRole('region', { name: '₱500.00 refund (0fd004)' })).toContainText('Charge that was not due (a second one, or after a waiver)');
  const zero = page.getByRole('region', { name: 'Refund with no usable amount (0fd005)' });
  await expect(zero).toContainText('No usable amount reported');
  await expect(zero).toContainText('It cannot be approved or rejected');
  await expect(zero).not.toContainText('Someone else must');
  await expect(zero.getByRole('button')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('approving a wrong amount says all that was received goes back, before the step-up', async ({ page }) => {
  await openSetAside(page);
  await page.getByRole('button', { name: 'Approve ₱450.00 refund (0fd001)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this refund?' });
  await expect(dialog).toContainText('Received ₱450.00, expected ₱500.00');
  await expect(dialog).toContainText('returns all ₱450.00 that was received');
  await expect(page.getByRole('dialog', { name: 'Confirm it is you' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve refund' }).click();
  await verify(page);
  await expect(page.getByText('not refunded until the payment provider confirms')).toBeVisible();
});

test('rejecting set-aside money keeps it in the queue with the note and date', async ({ page }) => {
  await openSetAside(page);
  await page.getByRole('button', { name: 'Reject ₱450.00 refund (0fd001)' }).click();
  const dialog = page.getByRole('dialog', { name: 'Reject this refund?' });
  await expect(dialog).toContainText('kept in the queue');
  await expect(dialog).not.toContainText('Rejecting is final');
  await dialog.getByLabel('Reason').fill('Waiting for the provider statement');
  await dialog.getByRole('button', { name: 'Reject refund' }).click();
  await verify(page);
  await expect(page.getByText('was kept in the queue')).toBeVisible();
  await expect(page.getByText('Rejected the')).toHaveCount(0);
  const card = page.getByRole('region', { name: '₱450.00 refund (0fd001)' });
  await expect(card).toContainText(/A rejection was recorded on .*23.*2026.*kept in the queue.*Waiting for the provider statement/);
  await expect(card).not.toContainText('Automatic processing stopped');
  await expect(card.getByRole('button', { name: 'Approve ₱450.00 refund (0fd001)' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a refund of a cancelled payment has its own label', async ({ page }) => {
  await openSetAside(page);
  await page.getByLabel('Show').selectOption('SUCCEEDED');
  await expect(page.getByRole('region', { name: '₱500.00 refund (0fd006)' })).toContainText('Money arrived for a payment the payer had cancelled');
});

// Two-person actions (D-10e, D-10f).
type Action = Refund['actions'][number];
const request = (extra: Partial<Action> = {}): Action => ({
  id: '01a1ee01-0000-7000-8000-00000000d001', action: 'MANUAL_RETURN', status: 'PENDING', reason: 'Sent by bank after the refusal', method: 'BANK_TRANSFER', reference: 'REF-SYNTH-1',
  returned_on: '2026-12-20', proof_scan_status: 'CLEAN', requested_by: '01a1ee01-0000-7000-8000-00000000c009', requested_at: '2026-12-21T02:00:00Z', decided_by: null, decided_at: null, decision_note: null, can_approve: true, can_reject: true, provider_reported: null, ...extra,
});
const REFUSED = setAside({ id: '01a1ee01-0000-7000-8000-0000000fd007', system_note: 'DUPLICATE_PAYMENT', status: 'FAILED', can_decide: false, available_actions: ['RESEND', 'MANUAL_RETURN'] });
const EMPTY_ENTRY: Refund = { ...ZERO, available_actions: ['CLOSE'] };
/** A made-up success, with its type: `answer<Data<'/path'>>(...)`. */
const answer = <T = never,>(data: NoInfer<T>, meta: object = {}) => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data, meta, message: null }) });
const conflict = (reason_code: string, message = 'x') => ({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, message, errors: {}, code: 'INVALID_STATE_TRANSITION', reason_code, request_id: null }) });

async function openActions(page: Page, rows: Refund[]) {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  const state = { rows, reads: 0 };
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    state.reads += 1;
    const status = new URL(r.request().url()).searchParams.get('status') ?? 'REQUESTED';
    const data = state.rows.filter((x) => x.status === status);
    return r.fulfill(answer<Refunds>(data, { page: 1, per_page: 25, total: data.length, last_page: 1 }));
  });
  await page.goto('/refunds');
  await expect(page.getByLabel('Show')).toBeVisible({ timeout: 60_000 });
  return state;
}

test('closing an entry without an amount: only the listed action, step-up, one key, then "Closed, no money"', async ({ page }) => {
  const state = await openActions(page, [EMPTY_ENTRY]);
  const sent = decisions(page);
  const keys: string[] = [];
  await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => {
    keys.push(r.request().headers()['idempotency-key']);
    if (keys.length === 1) return r.fulfill(error(403, 'STEP_UP_REQUIRED'));
    state.rows = [{ ...EMPTY_ENTRY, available_actions: [], actions: [request({ action: 'CLOSE', method: null, reference: null, returned_on: null, proof_scan_status: null, can_approve: false })] }];
    return r.fulfill(answer<Refund>(state.rows[0]));
  });
  const card = page.getByRole('region', { name: 'Refund with no usable amount (0fd005)' });
  await expect(card.getByRole('button', { name: /send again|manual return/i })).toHaveCount(0);
  await card.getByRole('button', { name: /Ask to close this entry/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Ask to close this entry?' });
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(dialog.getByText('at least 5 characters')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByLabel('Reason').fill('Checked with the provider, nothing was taken');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await verify(page);
  await expect(page.getByText('A different Finance person must approve it. Nothing has moved yet.')).toBeVisible();
  expect(new Set(keys).size).toBe(1);
  await expect(card).toContainText('Waiting for a second person');
  await expect(card).toContainText('A different Finance person must approve this');
  await expect(card.getByRole('button', { name: /Approve request/ })).toHaveCount(0);
});

test('a closed entry says "Closed, no money" and offers nothing', async ({ page }) => {
  await openActions(page, [{ ...ZERO, status: 'CLOSED' }]);
  await page.getByLabel('Show').selectOption('CLOSED');
  const card = page.getByRole('region', { name: 'Refund with no usable amount (0fd005)' });
  await expect(card).toContainText('Closed, no money');
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a manual return is sent with method, reference, date and proof, and is not called returned', async ({ page }) => {
  const state = await openActions(page, [REFUSED]);
  let body = '';
  await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => {
    body = r.request().postDataBuffer()!.toString('latin1');
    state.rows = [{ ...REFUSED, available_actions: [], actions: [request({ proof_scan_status: 'PENDING_SCAN', can_approve: false })] }];
    return r.fulfill(answer<Refund>(state.rows[0]));
  });
  await page.getByLabel('Show').selectOption('FAILED');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd007)' });
  await expect(card.getByRole('button', { name: /Ask to send again/ })).toBeVisible();
  await card.getByRole('button', { name: /Record a manual return/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Record a manual return?' });
  await dialog.getByRole('button', { name: 'Send request' }).click();
  for (const text of ['Choose how the money went back.', 'Give the transaction reference', 'Give the day the money was sent', 'Attach the proof.']) await expect(dialog.getByText(text)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByLabel('How the money went back').selectOption('BANK_TRANSFER');
  await dialog.getByLabel('Transaction reference').fill('REF-SYNTH-1');
  await dialog.getByLabel('Date sent').fill('2026-12-20');
  await dialog.getByLabel(/^Proof \(PDF/).setInputFiles({ name: 'synthetic-proof.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') });
  await dialog.getByLabel('Reason').fill('Sent by bank after the refusal');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('A different Finance person must approve it')).toBeVisible();
  for (const part of ['name="action"', 'MANUAL_RETURN', 'name="method"', 'BANK_TRANSFER', 'name="reference"', 'name="returned_on"', '2026-12-20', 'name="proof"']) expect(body).toContain(part);
  await expect(card).toContainText('still being scanned');
  await expect(card.getByRole('button', { name: /Download proof|Approve request/ })).toHaveCount(0);
  await expect(card).not.toContainText(/returned by|Returned another way/);
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(stored).not.toContain('synthetic-proof');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a blocked proof says so and cannot be downloaded', async ({ page }) => {
  await openActions(page, [{ ...REFUSED, available_actions: [], actions: [request({ proof_scan_status: 'QUARANTINED', can_approve: false })] }]);
  await page.getByLabel('Show').selectOption('FAILED');
  await expect(page.getByText('malware was found')).toBeVisible();
  await expect(page.getByRole('button', { name: /Download proof|Approve request/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Reject request/ })).toBeVisible();
});

test('a clean proof downloads under a neutral name; approving records the return only from the server answer', async ({ page }) => {
  const state = await openActions(page, [{ ...REFUSED, available_actions: [], actions: [request()] }]);
  await page.route(/\/actions\/[^/]+\/proof$/, (r) => r.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4 synthetic' }));
  await page.route(/\/actions\/[^/]+\/approve$/, (r) => {
    state.rows = [{ ...REFUSED, status: 'SUCCEEDED', returned_manually_at: '2026-12-22T03:00:00Z', available_actions: [], actions: [request({ status: 'APPROVED', can_approve: false, decided_at: '2026-12-22T03:00:00Z' })] }];
    return r.fulfill(answer<Refund>(state.rows[0]));
  });
  await page.getByLabel('Show').selectOption('FAILED');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Download proof/ }).click();
  expect((await download).suggestedFilename()).toBe('refund-proof-01a1ee01-0000-7000-8000-00000000d001.pdf');
  await page.getByRole('button', { name: /Approve request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve the request: manual return?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve request' }).click();
  await expect(page.getByText('as returned another way')).toBeVisible();
  await page.getByLabel('Show').selectOption('SUCCEEDED');
  await expect(page.getByRole('region', { name: '₱500.00 refund (0fd007)' })).toContainText('Returned another way, recorded');
});

for (const [code, text] of [
  ['not_applicable', 'This cannot be done for the refund in its present state.'],
  ['action_pending', 'already waiting for a second person'],
  ['amount_received', 'it cannot be closed'],
  ['provider_has_refund', 'has this refund after all'],
  ['proof_not_available', 'has not passed the malware scan'],
  ['amount_reported', 'has named an amount'],
  ['requester_not_eligible', 'may no longer ask for it'],
  ['new_return', 'Another return appeared'],
]) {
  test(`409 ${code}: a plain message and the entry is read again`, async ({ page }) => {
    const state = await openActions(page, [{ ...REFUSED, actions: [] }]);
    await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => r.fulfill(conflict(code, code === 'not_applicable' ? text : 'x')));
    await page.getByLabel('Show').selectOption('FAILED');
    await page.getByRole('button', { name: /Ask to send again/ }).click();
    const reads = state.reads;
    await page.getByRole('dialog').getByLabel('Reason').fill(REASON);
    await page.getByRole('dialog').getByRole('button', { name: 'Send request' }).click();
    await expect(page.getByText(text)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => state.reads).toBeGreaterThan(reads);
  });
}

test('an unanswered request is repeated with the same key, and nothing else is sent meanwhile', async ({ page }) => {
  const state = await openActions(page, [{ ...REFUSED, actions: [] }]);
  const keys: string[] = [];
  await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => {
    keys.push(r.request().headers()['idempotency-key']);
    return keys.length === 1 ? r.abort('connectionreset') : r.fulfill(answer<Refund>(state.rows[0]));
  });
  await page.getByLabel('Show').selectOption('FAILED');
  await page.getByRole('button', { name: /Ask to send again/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  await expect(page.getByRole('button', { name: /Record a manual return/ })).toBeDisabled();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Try the same request again' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('A different Finance person must approve it')).toBeVisible();
  expect(new Set(keys).size).toBe(1);
  expect(keys).toHaveLength(2);
});

// Needs review, handled outside and the differences from the provider's statement (D-10g, 6P-7, 6P-8).
const TWICE = setAside({
  id: '01a1ee01-0000-7000-8000-0000000fd008', system_note: 'DUPLICATE_PAYMENT', status: 'SUCCEEDED', can_decide: false, needs_review_at: '2026-12-22T01:00:00Z',
  review_reason: 'RETURNED_TWICE', outside_books: peso(50_000), available_actions: ['HANDLED_OUTSIDE'],
});
const NAMED: Refund = { ...ZERO, id: '01a1ee01-0000-7000-8000-0000000fd009', needs_review_at: '2026-12-22T02:00:00Z', review_reason: 'REPORTED_AFTER_HANDLED', provider_reported: { amount: 12_345, currency: 'USD' } };

/** A server that filters as the backend does and counts what needs review. */
async function openReview(page: Page, rows: Refund[], path = '/refunds') {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  const state = { rows, queries: [] as string[] };
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    const query = new URL(r.request().url()).searchParams;
    state.queries.push(query.toString());
    const data = state.rows.filter((x) => (query.get('needs_review') ? x.needs_review_at : query.get('outside_books') ? x.outside_books : x.status === (query.get('status') ?? 'REQUESTED')));
    return r.fulfill(answer<Refunds>(data, { page: 1, per_page: 25, total: data.length, last_page: 1, needs_review_count: state.rows.filter((x) => x.needs_review_at).length }));
  });
  await page.goto(path);
  await expect(page.getByLabel('Show')).toBeVisible({ timeout: 60_000 });
  return state;
}

test('needs review comes first with the server count, and each reason is worded', async ({ page }) => {
  const state = await openReview(page, [TWICE, NAMED]);
  await expect(page.getByText('2 refunds need review.')).toBeVisible();
  await expect(page.getByLabel('Show').locator('option').first()).toHaveText('Needs review (2)');
  await page.getByRole('button', { name: 'Show refunds that need review' }).press('Enter');
  const twice = page.getByRole('region', { name: '₱500.00 refund (0fd008)' });
  for (const text of ['Needs review: Returned more than once', 'gone back more than once', "Not in MediConnect's books₱500.00"]) await expect(twice).toContainText(text);
  const named = page.getByRole('region', { name: 'Refund with no usable amount (0fd009)' });
  for (const text of ['Reported again after it was handled', '12345 USD', 'named an amount that cannot be booked']) await expect(named).toContainText(text);
  expect(state.queries.at(-1)).toContain('needs_review=1');
  expect(state.queries.at(-1)).not.toContain('status=');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('the statement differences have their own filter and an empty text', async ({ page }) => {
  const state = await openReview(page, [NAMED]);
  await page.getByLabel('Show').selectOption('outside_books');
  await expect(page.getByText("No refunds differ from the payment provider's statement.")).toBeVisible();
  expect(state.queries.at(-1)).toContain('outside_books=1');
  expect(state.queries.at(-1)).not.toContain('status=');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('handled outside: reference, date and reason, two people, and no word of money moving', async ({ page }) => {
  const state = await openReview(page, [TWICE]);
  let body = '';
  await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => {
    body = r.request().postDataBuffer()!.toString('latin1');
    state.rows = [{ ...TWICE, available_actions: [], actions: [request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null, can_approve: false, can_reject: false })] }];
    return r.fulfill(answer<Refund>(state.rows[0]));
  });
  await page.getByLabel('Show').selectOption('needs_review');
  await page.getByRole('button', { name: /Record it as handled outside/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Record it as handled outside?' });
  await expect(dialog).toContainText('moves no money');
  await expect(dialog).toContainText('Nothing happens until a different Finance person approves');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  for (const text of ['Give the outside record reference', 'Give the day it was settled', 'at least 5 characters']) await expect(dialog.getByText(text)).toBeVisible();
  expect(body).toBe('');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByLabel('Outside record reference').fill('CASE-SYNTH-7');
  await dialog.getByLabel('Date settled').fill('2026-12-20');
  await dialog.getByLabel('Reason').fill('Agreed with the provider in writing');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(page.getByText('A different Finance person must approve it')).toBeVisible();
  for (const part of ['HANDLED_OUTSIDE', 'CASE-SYNTH-7', 'name="returned_on"', '2026-12-20']) expect(body).toContain(part);
  expect(body).not.toContain('name="method"');
  expect(body).not.toContain('name="proof"');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd008)' });
  await expect(card).toContainText('Date settled');
  // can_approve and can_reject are both false: neither button is offered.
  await expect(card.getByRole('button', { name: /Approve request|Reject request/ })).toHaveCount(0);
});

test('approving a handled-outside request records it only, and a closed entry is labelled as handled', async ({ page }) => {
  const held: Refund = { ...NAMED, review_reason: null, needs_review_at: null, available_actions: [], actions: [request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null })] };
  const state = await openReview(page, [held]);
  await page.route(/\/actions\/[^/]+\/approve$/, (r) => {
    state.rows = [{ ...held, status: 'CLOSED', handled_outside_at: '2026-12-23T03:00:00Z', actions: [request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null, status: 'APPROVED', can_approve: false, can_reject: false })] }];
    return r.fulfill(answer<Refund>(state.rows[0]));
  });
  await page.getByRole('button', { name: /Approve request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve the request: handled outside?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve request' }).click();
  await expect(page.getByText('as handled outside MediConnect. No money was moved.')).toBeVisible();
  await page.getByLabel('Show').selectOption('CLOSED');
  const card = page.getByRole('region', { name: 'Refund with no usable amount (0fd009)' });
  await expect(card).toContainText('Closed, handled outside');
  await expect(card).toContainText('Handled outside MediConnect, recorded');
  await expect(card).not.toContainText('Closed, no money');
});

test('a proof over 10 MB is refused before anything is sent', async ({ page }) => {
  await openActions(page, [REFUSED]);
  const sent = decisions(page);
  await page.getByLabel('Show').selectOption('FAILED');
  await page.getByRole('button', { name: /Record a manual return/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('How the money went back').selectOption('BANK_TRANSFER');
  await dialog.getByLabel('Transaction reference').fill('REF-SYNTH-1');
  await dialog.getByLabel('Date sent').fill('2026-12-20');
  await dialog.getByLabel(/^Proof/).setInputFiles({ name: 'big.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(10 * 1024 * 1024 + 1) });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(dialog.getByText('This file is over 10 MB')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a refused proof download is explained', async ({ page }) => {
  await openActions(page, [{ ...REFUSED, available_actions: [], actions: [request()] }]);
  await page.route(/\/actions\/[^/]+\/proof$/, (r) => r.fulfill(error(403, 'FORBIDDEN')));
  await page.getByLabel('Show').selectOption('FAILED');
  await page.getByRole('button', { name: /Download proof/ }).click();
  await expect(page.getByText('You cannot open this proof.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a link to a refund opens the review list with that refund focused', async ({ page }) => {
  await openReview(page, [TWICE, NAMED], `/refunds?view=needs_review&refund=${NAMED.id}`);
  await expect(page.locator(`#refund-${NAMED.id}`)).toBeFocused();
  await expect(page.getByLabel('Show')).toHaveValue('needs_review');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('a link to a refund that is no longer listed says so', async ({ page }) => {
  await openReview(page, [TWICE], `/refunds?view=needs_review&refund=${NAMED.id}`);
  await expect(page.getByText('is not on this page. It may already be settled')).toBeVisible();
});

// Review 6P-9: the client findings.
const RETURN_DUE: Refund = { ...TWICE, id: '01a1ee01-0000-7000-8000-0000000fd010', outside_books: null, available_actions: [], returns_on_their_way: 1 };

test('a second return still on its way: the card says to wait and offers nothing', async ({ page }) => {
  await openReview(page, [RETURN_DUE], '/refunds?view=needs_review');
  const card = page.getByRole('region', { name: '₱500.00 refund (0fd010)' });
  await expect(card).toContainText('A second return may be on its way. Do not settle anything yet. MediConnect keeps asking the provider.');
  await expect(card).not.toContainText('Settle the rest');
  await expect(card.getByRole('button')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('the approver sees the named amount, reference and date in the dialog', async ({ page }) => {
  const asked = request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null, reference: 'CASE-SYNTH-9', provider_reported: { amount: 500, currency: '' } });
  await openReview(page, [{ ...NAMED, review_reason: 'REPORTED_AFTER_CLOSE', status: 'CLOSED', available_actions: [], actions: [asked] }], '/refunds?view=needs_review');
  const card = page.getByRole('region', { name: 'Refund with no usable amount (0fd009)' });
  for (const text of ['Closed, amount named later', 'The provider named an amount after this entry was closed.', 'Amount the provider named when asked500, no currency named']) await expect(card).toContainText(text);
  await expect(card).not.toContainText('Closed, no money');
  await page.getByRole('button', { name: /Approve request/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve the request: handled outside?' });
  for (const text of ['Amount the provider named when asked500, no currency named', 'ReferenceCASE-SYNTH-9', 'Date settled2026-12-20']) await expect(dialog).toContainText(text);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('409 amount_changed says to reject and ask again', async ({ page }) => {
  await openReview(page, [{ ...NAMED, actions: [request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null })] }], '/refunds?view=needs_review');
  await page.route(/\/actions\/[^/]+\/approve$/, (r) => r.fulfill(conflict('amount_changed')));
  await page.getByRole('button', { name: /Approve request/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve request' }).click();
  await expect(page.getByText('The amount the provider names has changed, or it names none any more. Reject this request and ask again.')).toBeVisible();
});

test('after a 500 only "we do not know" is said, and the banner does not claim everything is blocked', async ({ page }) => {
  await openActions(page, [{ ...REFUSED, actions: [] }]);
  await page.route(/\/admin\/refunds\/[^/]+\/actions$/, (r) => r.fulfill(error(500, 'SERVER_ERROR')));
  await page.getByLabel('Show').selectOption('FAILED');
  await page.getByRole('button', { name: /Ask to send again/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  await expect(dialog).not.toContainText('Something went wrong on our side');
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  await expect(page.getByText('approving and rejecting refunds still works')).toBeVisible();
  await expect(page.getByText('nothing else can be sent')).toHaveCount(0);
});

test('after a 500 on a refund decision only "we do not know" is said', async ({ page }) => {
  await open(page);
  await page.route(APPROVE_URL, (r) => r.fulfill(error(500, 'SERVER_ERROR')));
  const dialog = await approve(page);
  await expect(dialog).toContainText('We do not know if your decision went through');
  await expect(dialog).not.toContainText('Something went wrong on our side');
});

test('the error of "How the money went back" belongs to its field', async ({ page }) => {
  await openActions(page, [REFUSED]);
  await page.getByLabel('Show').selectOption('FAILED');
  await page.getByRole('button', { name: /Record a manual return/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  const field = dialog.getByLabel('How the money went back');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAccessibleDescription('Choose how the money went back.');
  expect(await axeViolations(page)).toEqual([]);
});

// Review 6P-10: the client findings.
const SETTLE = 'Settle the rest outside MediConnect';
for (const c of [
  { name: 'S2w: two sent and a third on its way', row: { outside_books: peso(50_000), returns_on_their_way: 1 } },
  { name: 'S1w: one handled and a new one on its way', row: { outside_books: null, returns_on_their_way: 1 } },
]) {
  test(`${c.name}: no word of settling`, async ({ page }) => {
    await openReview(page, [{ ...TWICE, available_actions: [], ...c.row }], '/refunds?view=needs_review');
    const card = page.getByRole('region', { name: '₱500.00 refund (0fd008)' });
    await expect(card).toContainText('A second return may be on its way. Do not settle anything yet.');
    await expect(card).not.toContainText('Settle the rest');
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

for (const c of [
  { name: 'S2: two sent, nothing on its way', actions: ['HANDLED_OUTSIDE' as const] },
  { name: 'someone connected to the money', actions: [] as Refund['available_actions'] },
]) {
  test(`${c.name}: says to settle and claims no return on its way`, async ({ page }) => {
    await openReview(page, [{ ...TWICE, available_actions: c.actions }], '/refunds?view=needs_review');
    const card = page.getByRole('region', { name: '₱500.00 refund (0fd008)' });
    await expect(card).toContainText(SETTLE);
    await expect(card).not.toContainText('on its way');
    await expect(card.getByRole('button')).toHaveCount(c.actions.length);
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

for (const c of [
  { name: 'nothing named any more', reported: null, text: 'The provider no longer names an amount for an entry already handled outside MediConnect. Check with the provider.' },
  { name: 'money named again', reported: { amount: 12_345, currency: 'USD' }, text: 'The payment provider reported money again for an entry already handled outside MediConnect.' },
]) {
  test(`handled entry, ${c.name}`, async ({ page }) => {
    await openReview(page, [{ ...NAMED, provider_reported: c.reported }], '/refunds?view=needs_review');
    const card = page.getByRole('region', { name: 'Refund with no usable amount (0fd009)' });
    await expect(card).toContainText(c.text);
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

test('a withdrawn request: the approver is shown why', async ({ page }) => {
  const why = 'The system withdrew this request. The provider has the refund.';
  await openReview(page, [{ ...NAMED, actions: [request({ action: 'HANDLED_OUTSIDE', method: null, proof_scan_status: null })] }], '/refunds?view=needs_review');
  await page.route(/\/actions\/[^/]+\/approve$/, (r) => r.fulfill(conflict('not_applicable', why)));
  await page.getByRole('button', { name: /Approve request/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve request' }).click();
  await expect(page.getByText(why)).toBeVisible();
  await expect(dialog).toBeHidden();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});
