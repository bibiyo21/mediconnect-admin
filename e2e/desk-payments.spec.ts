import { expect, test, type Page, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data, type Schema } from '../tests/contract';

type Detail = Data<'/appointments/{id}'>;
type Payment = Schema<'ClinicPaymentResource'>;
type Row = Data<'/admin/clinic-payments'>[number];
type Entry = NonNullable<Detail['desk_payments']>[number];
type Recorded = Data<'/appointments/{id}/clinic-payment', 'post'>;
const reply = <T = never,>(r: Route, status: number, data: NoInfer<T>, extra: object = {}) => r.fulfill({
  status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, data, meta: { page: 1, per_page: 25, total: 1, last_page: 1 }, message: null, errors: {}, ...extra }),
});

const peso = (amount: number) => ({ amount, currency: 'PHP' });
const PAYMENT_ID = '01a1ef01-0000-7000-8000-00000000c101';
const LONG_SLIP = 'A'.repeat(64);
const entry = (n: number, amount: number, extra: Partial<Entry> = {}): Entry => ({
  id: `01a1ef01-0000-7000-8000-00000000c10${n}`, amount_collected: amount, currency: 'PHP', method: 'CASH', recorded_at: '2027-01-11T03:00:00Z', ...extra,
});
const payment = (extra: Partial<Payment> = {}): Payment => ({
  id: PAYMENT_ID, appointment_id: APPOINTMENT_ID, kind: 'SELF_PAY', method: 'CASH', amount_due: 50_000, amount_collected: 20_000, currency: 'PHP',
  shortfall_reason: null, recorded_at: '2027-01-11T03:00:00Z', voided_at: null, void_reason: null, ...extra,
});

const visit = (extra: Partial<Detail> = {}): Detail => ({
  ...appointment, status: 'COMPLETED', needs_rescheduling: false, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, history: [], reschedule_proposal: null,
  allowed_actions: ['record_clinic_payment'], doctor_service_mode_id: 'mode1', clinic_payment: null, coverage: null, due_at_clinic: peso(50_000), ...extra,
});
/** The visit after one part-payment of 200.00 of 500.00. */
const partly: Partial<Detail> = {
  due_at_clinic: peso(30_000), paid_at_clinic: peso(20_000), clinic_payment: { amount_collected: 20_000, currency: 'PHP', recorded_at: '2027-01-11T03:00:00Z' },
  desk_payments: [entry(1, 20_000, { reference: 'OR-1001' })],
};

async function openVisit(page: Page, extra: Partial<Detail> = {}, roles = ['CLINIC_STAFF']) {
  await mockApi(page, { roles });
  let current = visit(extra);
  const server = { reads: 0, down: false, set: (next: Partial<Detail>) => { current = visit(next); } };
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => {
    server.reads += 1;
    return server.down ? r.abort('internetdisconnected') : reply<Detail>(r, 200, current);
  });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  return server;
}

/** Every record request, answered by `answer` with its number (1 is the first). */
async function records(page: Page, answer: (r: Route, n: number) => Promise<void>) {
  const sent: { key: string; body: unknown }[] = [];
  await page.route('**/clinic-payment', (r) => {
    sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    return answer(r, sent.length);
  });
  return sent;
}

const card = (page: Page) => page.getByRole('region', { name: 'Payment at the clinic' });
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Record payment' });
const clean = async (page: Page) => {
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
};
const record = async (page: Page, method = 'CASH') => {
  await card(page).getByRole('button', { name: 'Record payment' }).click();
  await dialogOf(page).getByLabel('How it was paid').selectOption(method);
  await dialogOf(page).getByRole('button', { name: 'Record payment' }).click();
};

test('staff record a part-payment by keyboard; the rest and the record are the server’s', async ({ page }) => {
  const server = await openVisit(page);
  const sent = await records(page, (r) => {
    server.set({ ...partly, desk_payments: [entry(1, 20_000, { method: 'CARD', reference: LONG_SLIP })] });
    return reply<Recorded>(r, 201, payment({ method: 'CARD', reference: LONG_SLIP }));
  });
  await expect(card(page)).toContainText('Still to collect: ₱500.00');
  await expect(card(page).getByRole('listitem')).toHaveCount(0);
  await expect(card(page)).not.toContainText('receipt');
  await card(page).getByRole('button', { name: 'Record payment' }).focus();
  await page.keyboard.press('Enter');
  const dialog = dialogOf(page);
  await expect(dialog.getByLabel('Amount collected')).toHaveValue('500.00');
  await expect(dialog.getByLabel('How it was paid')).toHaveValue('');
  await expect(dialog.getByLabel('How it was paid').getByRole('option')).toHaveText(['Choose how', 'Cash', 'Card', 'Bank transfer', 'Other']);
  await expect(dialog.getByLabel('Slip or transaction number (optional)')).toHaveAccessibleDescription('No names or health details.');
  await expect(dialog).toContainText('Still to collect: ₱500.00');
  await expect(dialog).toContainText('A part-payment is possible. The rest stays due.');
  await expect(dialog).toContainText('Your clinic cannot undo this. Only MediConnect Finance can correct it later.');
  await expect(dialog).not.toContainText(/commission|Why less/i);

  const submit = dialog.getByRole('button', { name: 'Record payment' });
  await submit.click();
  await expect(dialog).toContainText('Say how it was paid.');
  await dialog.getByLabel('Amount collected').fill('500.01');
  await dialog.getByLabel('How it was paid').selectOption('CARD');
  await dialog.getByLabel('Slip or transaction number (optional)').fill('slip: Juan, flu');
  await submit.click();
  await expect(dialog).toContainText('Record no more than is still due.');
  await expect(dialog).toContainText('Use up to 64 letters, numbers, spaces and these signs');
  await dialog.getByLabel('Amount collected').fill('0');
  await submit.click();
  await expect(dialog).toContainText('Record what was collected.');
  expect(sent).toHaveLength(0);

  await dialog.getByLabel('Amount collected').fill('200');
  await dialog.getByLabel('Slip or transaction number (optional)').fill(`  ${LONG_SLIP} `);
  await expect(dialog).toContainText('You are recording ₱200.00.');
  await page.setViewportSize({ width: 320, height: 720 });
  await clean(page);
  await submit.dblclick();
  await expect(card(page)).toContainText('Recorded ₱200.00.');
  await expect(card(page)).toContainText('Still to collect: ₱300.00');
  await expect(card(page).getByRole('listitem')).toHaveText(`Jan 11, 2027, 11:00 AM, Card: ₱200.00. Slip or transaction number: ${LONG_SLIP}`);
  await expect(card(page)).toContainText('This is the clinic’s record, not an official receipt.');
  await expect(card(page)).not.toContainText(/commission/i);
  await expect(card(page).getByRole('link')).toHaveCount(0); // no list page for staff
  expect(sent).toHaveLength(1);
  expect(sent[0].key).toBeTruthy();
  expect(sent[0].body).toEqual({ amount_collected: 20_000, method: 'CARD', reference: LONG_SLIP, expected_balance: 50_000 });
  await clean(page);
});

test('a lost answer: the visit is read first, nothing is called saved, and the retry repeats the request', async ({ page }) => {
  // A part recorded earlier must not be taken for an answer to this attempt.
  const server = await openVisit(page, partly, ['CLINIC_MANAGER']);
  const sent = await records(page, (r, n) => n === 1 ? r.abort('connectionreset') : reply<Recorded>(r, 201, payment({ amount_collected: 30_000 })));
  const before = server.reads;
  await record(page, 'BANK_TRANSFER');
  await expect(card(page)).toContainText('We got no answer, so we do not know if your payment record was saved.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => server.reads).toBeGreaterThan(before);
  await expect(card(page)).not.toContainText('Recorded ₱');
  await expect(card(page).getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await clean(page);

  await card(page).getByRole('button', { name: 'Try recording again' }).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByLabel('Amount collected')).toHaveValue('300.00');
  await expect(dialog.getByLabel('Amount collected')).toHaveAttribute('readonly', '');
  await expect(dialog.getByLabel('How it was paid')).toHaveValue('BANK_TRANSFER');
  await expect(dialog.getByLabel('How it was paid')).toBeDisabled();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page)).toContainText('Recorded ₱300.00.');
  await expect(card(page)).not.toContainText('We got no answer');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0].body).toEqual({ amount_collected: 30_000, method: 'BANK_TRANSFER', expected_balance: 30_000 });
});

test('the key survives a visit that cannot be read and a retry that never leaves', async ({ page }) => {
  const server = await openVisit(page);
  const sent = await records(page, (r, n) => {
    if (n > 1) return reply<Recorded>(r, 201, payment({ amount_collected: 50_000 }));
    server.down = true;
    return r.abort('connectionreset');
  });
  await record(page);
  await expect(page.getByText('We could not reach the MediConnect API.')).toBeVisible();
  server.down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page)).toContainText('We got no answer');

  let offline = true;
  await page.route('**/sanctum/csrf-cookie', (r) => offline ? r.abort('internetdisconnected') : r.fulfill({ status: 204 }));
  await card(page).getByRole('button', { name: 'Try recording again' }).click();
  const dialog = dialogOf(page);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toContainText('We could not reach the MediConnect API.');
  expect(sent).toHaveLength(1);
  offline = false;
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page)).toContainText('Recorded ₱500.00.');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test('somebody else recorded meanwhile: nothing is saved or kept, the new rest is shown and a new request sent', async ({ page }) => {
  const server = await openVisit(page);
  const sent = await records(page, (r, n) => {
    if (n === 1) {
      server.set(partly);
      return reply<null>(r, 409, null, { code: 'CONFLICT', reason_code: 'balance_changed', message: 'What is still due at the clinic has changed.' });
    }
    return reply<Recorded>(r, 201, payment({ amount_collected: 30_000 }));
  });
  await record(page);
  const dialog = dialogOf(page);
  await expect(dialog).toContainText('Someone else recorded a payment or discount meanwhile. Nothing was saved. Still to collect is now ₱300.00.');
  await expect(dialog.getByLabel('Amount collected')).toHaveValue('');
  await expect(dialog.getByLabel('How it was paid')).toHaveValue('');
  await clean(page);
  await dialog.getByLabel('Amount collected').fill('300');
  await dialog.getByLabel('How it was paid').selectOption('CASH');
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(card(page)).toContainText('Recorded ₱300.00.');
  expect(sent[1].key).not.toBe(sent[0].key);
  expect(sent[1].body).toEqual({ amount_collected: 30_000, method: 'CASH', expected_balance: 30_000 });
});

for (const [status, reason, message, shown] of [
  [409, 'already_recorded', 'Everything due at the clinic is already recorded.', 'Everything due at the clinic is already recorded.'],
  [409, 'visit_not_completed', 'Complete the visit before recording the payment.', 'Complete the visit before recording the payment.'],
  [409, 'nothing_to_pay', 'Nothing is due at the clinic for this visit.', 'Nothing is due at the clinic for this visit.'],
  [403, 'conflict_of_interest', 'Somebody else must record your own payment.', 'Someone else must record this payment: the visit is yours or a dependant’s, or you made the booking.'],
] as const) {
  test(`refused (${reason}): said plainly, and the visit is read again`, async ({ page }) => {
    const server = await openVisit(page);
    await records(page, (r) => {
      server.set({ allowed_actions: [], due_at_clinic: peso(0) });
      return reply<null>(r, status, null, { code: status === 403 ? 'FORBIDDEN' : 'CONFLICT', reason_code: reason, message });
    });
    await record(page);
    await expect(card(page)).toContainText(`${shown} Your request changed nothing.`);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card(page).getByRole('button')).toHaveCount(0);
  });
}

test('without the action there is no button; with nothing left nothing is said of a rest', async ({ page }) => {
  // A doctor or an administrator: the server offers nothing and sends no slip numbers.
  const server = await openVisit(page, { ...partly, allowed_actions: [], desk_payments: [entry(1, 20_000)] }, ['ADMIN']);
  await expect(card(page)).toContainText('Still to collect: ₱300.00');
  await expect(card(page).getByRole('listitem')).toHaveText('Jan 11, 2027, 11:00 AM, Cash: ₱200.00');
  await expect(card(page).getByRole('button')).toHaveCount(0);
  await expect(card(page).getByRole('link', { name: 'Clinic payments' })).toBeVisible();
  await clean(page);

  server.set({ allowed_actions: [], due_at_clinic: peso(0), desk_payments: [entry(1, 20_000), entry(2, 30_000, { method: 'OTHER' })] });
  await page.reload();
  await expect(card(page).getByRole('listitem')).toHaveCount(2);
  await expect(card(page)).not.toContainText(/Still to collect|paid in full/i);

  for (const none of [
    { allowed_actions: [], due_at_clinic: peso(0) },
    { allowed_actions: [], due_at_clinic: undefined },
    { allowed_actions: [], status: 'CHECKED_IN' as const },
  ]) {
    server.set(none);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Details' })).toBeVisible();
    await expect(card(page)).toHaveCount(0);
  }
});

const clinic = { id: appointment.location.clinic_id, name: appointment.location.clinic_name };
const row = (extra: Partial<Row> = {}): Row => ({
  appointment_id: APPOINTMENT_ID, reference_code: 'MC-TEST01', clinic, location: { id: appointment.location.id, name: 'Makati branch' },
  doctor: appointment.doctor, starts_at: appointment.starts_at, timezone: 'Asia/Manila', fee_amount: 60_000, currency: 'PHP', missing_group: null, payment: null, ...extra,
});
const owing = row({ desk: { amount_due: 50_000, amount_collected: 20_000, balance: 30_000 } });

async function openList(page: Page, roles: string[], answer: (r: Route, query: URLSearchParams) => Promise<void>) {
  await mockApi(page, { roles });
  await page.route(/\/api\/v1\/admin\/clinic-payments\/balances(\?.*)?$/, (r) => reply<Data<'/admin/clinic-payments/balances'>>(r, 200, []));
  await page.route(/\/api\/v1\/admin\/clinic-payments(\?.*)?$/, (r) => answer(r, new URL(r.request().url()).searchParams));
  await page.goto('/clinic-payments');
  await expect(page.getByRole('heading', { level: 1, name: 'Clinic payments' })).toBeVisible({ timeout: 60_000 });
}
const visitCard = (page: Page) => page.getByRole('region', { name: 'Visit MC-TEST01' });
const show = (page: Page, view: string) => page.getByLabel('Show', { exact: true }).selectOption(view);

test('Still to collect: due, collected and rest of each visit, pages, clinic filter and a link for managers', async ({ page }) => {
  const queries: URLSearchParams[] = [];
  await openList(page, ['CLINIC_MANAGER'], (r, query) => {
    queries.push(query);
    const n = Number(query.get('page'));
    return reply<Row[]>(r, 200, query.get('view') === 'balance_due' ? [owing] : [], { meta: { page: n, per_page: 25, total: 26, last_page: 2 } });
  });
  await page.getByLabel('Show', { exact: true }).focus();
  await show(page, 'balance_due');
  await expect(visitCard(page)).toContainText('Self-pay');
  await expect(visitCard(page)).toContainText('Santos Family Clinic, Makati branch');
  await expect(visitCard(page).locator('dt')).toHaveText(['Clinic', 'Doctor', 'Visit time', 'Fee at booking', 'Due at the clinic', 'Collected by the clinic', 'Still to collect']);
  await expect(visitCard(page).locator('dd').nth(4)).toHaveText('₱500.00');
  await expect(visitCard(page).locator('dd').nth(5)).toHaveText('₱200.00');
  await expect(visitCard(page).locator('dd').nth(6)).toHaveText('₱300.00');
  await expect(visitCard(page)).not.toContainText(/commission/i);
  await expect(visitCard(page).getByRole('link', { name: 'Open visit MC-TEST01' })).toHaveAttribute('href', `/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('button', { name: /Void/ })).toHaveCount(0);
  await expect(page.getByText('Completed self-pay visits. Dates are the day of the visit.')).toBeVisible();
  await page.getByRole('navigation', { name: 'Pagination' }).getByRole('button', { name: 'Next' }).click();
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('2');
  await visitCard(page).getByRole('button', { name: /Show only this clinic/ }).click();
  await expect.poll(() => queries.at(-1)?.get('clinic_id')).toBe(clinic.id);
  expect(queries.at(-1)!.get('page')).toBe('1');
  expect(queries.at(-1)!.get('view')).toBe('balance_due');
  await clean(page);
  await page.setViewportSize({ width: 320, height: 720 });
  await clean(page);
});

test('Still to collect: loading, offline, error and empty', async ({ page }) => {
  let state: 'slow' | 'offline' | 'error' | 'empty' = 'slow';
  let release = () => {};
  await openList(page, ['FINANCE_OFFICER'], async (r, query) => {
    if (query.get('view') !== 'balance_due') return reply<Row[]>(r, 200, []);
    if (state === 'slow') await new Promise<void>((done) => { release = done; });
    if (state === 'offline') return r.abort('internetdisconnected');
    if (state === 'error') return reply<null>(r, 500, null, { code: 'SERVER_ERROR' });
    return reply<Row[]>(r, 200, state === 'empty' ? [] : [owing]);
  });
  await show(page, 'balance_due');
  await expect(page.getByText('Loading clinic payments')).toBeVisible();
  state = 'offline';
  release();
  await expect(page.getByText('We could not reach the MediConnect API.')).toBeVisible();
  await expect(visitCard(page)).toHaveCount(0);
  await clean(page);
  state = 'error';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Something went wrong on our side.')).toBeVisible();
  state = 'empty';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No visits with money still to collect match these filters.')).toBeVisible();
  await clean(page);
});

test('Finance sees method, slip number and self-pay, and voids a self-pay record with no word of commission', async ({ page }) => {
  // The API sends Finance a commission of zero on self-pay records; the page names none.
  const selfPay = payment({ method: 'BANK_TRANSFER', reference: LONG_SLIP, commission_amount: 0 });
  await openList(page, ['FINANCE_OFFICER'], (r, query) => {
    const view = query.get('view');
    return reply<Row[]>(r, 200, view === 'balance_due' ? [owing]
      : [row({ payment: view === 'voided' ? { ...selfPay, voided_at: '2027-01-12T01:00:00Z', void_reason: 'WRONG_AMOUNT' } : selfPay })]);
  });
  const voids: unknown[] = [];
  await page.route('**/clinic-payments/*/void', (r) => {
    voids.push(r.request().postDataJSON());
    return reply<Data<'/admin/clinic-payments/{id}/void', 'post'>>(r, 200, { ...selfPay, voided_at: '2027-01-12T01:00:00Z', void_reason: 'WRONG_AMOUNT' });
  });
  const assertRecord = async () => {
    await expect(visitCard(page)).toContainText('Self-pay');
    await expect(visitCard(page)).toContainText('Bank transfer');
    await expect(visitCard(page)).toContainText(LONG_SLIP);
    await expect(visitCard(page)).toContainText('₱200.00');
    await expect(visitCard(page)).not.toContainText(/commission/i);
  };
  await assertRecord();
  await page.setViewportSize({ width: 320, height: 720 });
  await clean(page);
  await show(page, 'voided');
  await expect(visitCard(page)).toContainText('Wrong amount');
  await assertRecord();
  await show(page, 'balance_due');
  await expect(visitCard(page)).toContainText('₱300.00');
  await expect(visitCard(page).getByRole('link')).toHaveCount(0);

  await show(page, 'recorded');
  await page.getByRole('button', { name: 'Void record for visit MC-TEST01' }).click();
  const dialog = page.getByRole('dialog', { name: 'Void this record?' });
  await expect(dialog).toContainText('The record is kept as voided, and the clinic can record the payment again. No money moves.');
  await expect(dialog).not.toContainText(/commission/i);
  await dialog.getByLabel('Reason').selectOption('WRONG_AMOUNT');
  await clean(page);
  await dialog.getByRole('button', { name: 'Void record' }).click();
  await expect(page.getByText('Voided the record for visit MC-TEST01. The clinic can record the payment again.')).toBeVisible();
  expect(voids).toEqual([{ reason: 'WRONG_AMOUNT' }]);
});

test('money given back that was never owed is named, only where the server says so', async ({ page }) => {
  await openList(page, ['CLINIC_MANAGER'], (r, query) => reply<Row[]>(r, 200, query.get('view') === 'balance_due'
    ? [owing, row({ appointment_id: 'other', reference_code: 'MC-TEST02', desk: { amount_due: 50_000, amount_collected: 15_000, not_owed: 5_000, balance: 30_000 } })] : []));
  await show(page, 'balance_due');
  await expect(visitCard(page)).not.toContainText('No longer owed');
  const second = page.getByRole('region', { name: 'Visit MC-TEST02' });
  await expect(second.locator('dt')).toHaveText(['Clinic', 'Doctor', 'Visit time', 'Fee at booking', 'Due at the clinic', 'Collected by the clinic', 'No longer owed', 'Still to collect']);
  await expect(second.locator('dd').nth(6)).toHaveText('₱50.00');
  await clean(page);
});
