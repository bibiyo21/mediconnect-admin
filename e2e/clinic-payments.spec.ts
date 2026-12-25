import { expect, test, type Page, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data, type Schema } from '../tests/contract';

type Detail = Data<'/appointments/{id}'>;
type Payment = Schema<'ClinicPaymentResource'>;
/** A made-up answer, with the type of its data: `reply<Data<'/path'>>(...)`. */
const reply = <T = never,>(r: Route, status: number, data: NoInfer<T>, extra: object = {}) => r.fulfill({
  status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, data, meta: { page: 1, per_page: 25, total: 1, last_page: 1 }, message: null, errors: {}, ...extra }),
});

const PAYMENT_ID = '01a1ef01-0000-7000-8000-00000000c001';
const clinic = { id: appointment.location.clinic_id, name: appointment.location.clinic_name };
const payment = (extra: Partial<Payment> = {}): Payment => ({
  id: PAYMENT_ID, appointment_id: APPOINTMENT_ID, amount_due: 50_000, amount_collected: 40_000, currency: 'PHP',
  shortfall_reason: 'CLINIC_DISCOUNT', commission_amount: 4_000, recorded_at: '2027-01-11T03:00:00Z', voided_at: null, void_reason: null, ...extra,
});
type Row = Data<'/admin/clinic-payments'>[number];
const row = (extra: Partial<Row> = {}): Row => ({
  appointment_id: APPOINTMENT_ID, reference_code: 'MC-TEST01', clinic, location: { id: appointment.location.id, name: 'Makati branch' },
  doctor: appointment.doctor, starts_at: appointment.starts_at, timezone: 'Asia/Manila', fee_amount: 50_000, currency: 'PHP', missing_group: null, payment: payment(), ...extra,
});

const visit = (extra: Partial<Detail> = {}): Detail => ({
  ...appointment, status: 'COMPLETED', needs_rescheduling: false, payer_type: 'HMO', has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, history: [], reschedule_proposal: null,
  allowed_actions: ['record_clinic_payment'], doctor_service_mode_id: 'mode1', clinic_payment: null,
  coverage: { id: 'cv1', status: 'REJECTED', loa_required: false, checked_at: '2027-01-10T01:00:00Z', self_pay_consented: true, blocking_reason: null }, ...extra,
});

async function openVisit(page: Page, extra: Partial<Detail> = {}, roles = ['CLINIC_STAFF']) {
  await mockApi(page, { roles });
  let current = visit(extra);
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => reply<Detail>(r, 200, current));
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  return { set: (next: Partial<Detail>) => { current = visit(next); } };
}

const card = (page: Page) => page.getByRole('region', { name: 'Payment at the clinic' });
const clean = async (page: Page) => {
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
};

test('the desk records the full fee with one request, by keyboard', async ({ page }) => {
  const { set } = await openVisit(page);
  const sent: { key: string; body: unknown }[] = [];
  await page.route('**/clinic-payment', (r) => {
    sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    set({ allowed_actions: [], clinic_payment: { amount_collected: 50_000, currency: 'PHP', recorded_at: '2027-01-11T03:00:00Z' } });
    return reply<Data<'/appointments/{id}/clinic-payment', 'post'>>(r, 201, payment({ amount_collected: 50_000, shortfall_reason: null, commission_amount: undefined }));
  });
  await card(page).getByRole('button', { name: 'Record payment' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Record payment' });
  await expect(dialog.getByLabel('Amount collected (PHP)')).toHaveValue('500.00');
  await expect(dialog).toContainText('Visit MC-TEST01, Testa Patient,');
  await expect(dialog).toContainText('Only MediConnect Finance can correct it later.');
  await expect(dialog).toContainText('You are recording ₱500.00.');
  await expect(dialog).not.toContainText('commission'); // for managers only
  await clean(page);
  await dialog.getByRole('button', { name: 'Record payment' }).dblclick();
  await expect(card(page)).toContainText('Recorded ₱500.00.');
  await expect(card(page)).toContainText('Paid at the clinic: ₱500.00');
  await expect(card(page)).not.toContainText('commission owed');
  await expect(card(page).getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].key).toBeTruthy();
  expect(sent[0].body).toEqual({ amount_collected: 50_000, shortfall_reason: null });
  await clean(page);
});

test('a discount needs a reason; a manager sees the commission as owed; a lost answer repeats the same request', async ({ page }) => {
  await openVisit(page, {}, ['CLINIC_MANAGER']);
  const sent: { key: string; body: unknown }[] = [];
  await page.route('**/clinic-payment', (r) => {
    sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    return sent.length === 1 ? r.abort('connectionreset') : reply<Data<'/appointments/{id}/clinic-payment', 'post'>>(r, 201, payment());
  });
  await card(page).getByRole('button', { name: 'Record payment' }).click();
  const dialog = page.getByRole('dialog');
  const amount = dialog.getByLabel('Amount collected (PHP)');
  await expect(dialog).toContainText('MediConnect commission applies to this payment.');
  await amount.fill('4,00');
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog).toContainText('Use a period for centavos');
  expect(sent).toHaveLength(0);
  await amount.fill('900');
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog).toContainText('record no more than that');
  await amount.fill('400');
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog).toContainText('Say why less than the fee was collected.');
  expect(sent).toHaveLength(0);
  await dialog.getByLabel('Why less than the fee').selectOption('CLINIC_DISCOUNT');
  await dialog.getByRole('button', { name: 'Record payment' }).click();
  await expect(dialog).toContainText('We do not know if your request went through.');
  await expect(amount).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(card(page)).toContainText('MediConnect commission owed on it: ₱40.00. Nothing is deducted now.');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[0].body).toEqual({ amount_collected: 40_000, shortfall_reason: 'CLINIC_DISCOUNT' });
});

test('after a lost answer, a read that shows the payment clears the warning', async ({ page }) => {
  const { set } = await openVisit(page);
  await page.route('**/clinic-payment', (r) => {
    set({ allowed_actions: [], clinic_payment: { amount_collected: 50_000, currency: 'PHP', recorded_at: '2027-01-11T03:00:00Z' } });
    return r.abort('connectionreset');
  });
  await card(page).getByRole('button', { name: 'Record payment' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Close and check' }).click();
  await expect(card(page)).toContainText('Paid at the clinic: ₱500.00');
  await expect(card(page)).not.toContainText('No answer');
  await expect(card(page).getByRole('button')).toHaveCount(0);
});

test('zero is sent as not collected, and a refusal is shown and re-read', async ({ page }) => {
  await openVisit(page);
  let body: unknown;
  await page.route('**/clinic-payment', (r) => {
    body = r.request().postDataJSON();
    return reply<null>(r, 409, null, { message: 'A payment is already recorded for this visit.', code: 'CONFLICT', reason_code: 'already_recorded' });
  });
  await card(page).getByRole('button', { name: 'Record payment' }).click();
  await page.getByRole('dialog').getByLabel('Amount collected (PHP)').fill('0');
  await page.getByRole('dialog').getByRole('button', { name: 'Record payment' }).click();
  await expect(card(page)).toContainText('A payment is already recorded for this visit. Your request changed nothing.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(body).toEqual({ amount_collected: 0, shortfall_reason: 'NOT_COLLECTED' });
});

test('before completion with no agreement, staff are told to ask in the app; no button without the action', async ({ page }) => {
  await openVisit(page, { status: 'CHECKED_IN', allowed_actions: [], coverage: { id: 'cv1', status: 'UNAVAILABLE', loa_required: null, checked_at: null, self_pay_consented: false, blocking_reason: null } });
  await expect(card(page)).toContainText('The HMO could not be reached, so coverage is not confirmed.');
  await expect(card(page)).toContainText('ask them to agree in the app before you complete the visit. After that, coverage can no longer be recorded.');
  await expect(card(page)).not.toContainText('does not cover');
  await expect(card(page).getByRole('button')).toHaveCount(0);
  await clean(page);
});

const rejected: Detail['coverage'] = { id: 'cv1', status: 'REJECTED', loa_required: false, checked_at: '2027-01-10T01:00:00Z', self_pay_consented: false, blocking_reason: null };

test('a rejected, interrupted visit still asks for agreement; a visit with no fee does not', async ({ page }) => {
  const { set } = await openVisit(page, { status: 'INTERRUPTED', allowed_actions: [], coverage: rejected });
  await expect(card(page)).toContainText('The HMO does not cover this visit.');
  set({ status: 'CHECKED_IN', allowed_actions: [], coverage: rejected, fee: { amount: 0, currency: 'PHP' } });
  await page.reload();
  await expect(page.getByRole('region', { name: 'Details' })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test('a self-pay visit has no payment card', async ({ page }) => {
  await openVisit(page, { payer_type: 'SELF_PAY', coverage: null, allowed_actions: [] });
  await expect(page.getByRole('region', { name: 'Details' })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

async function openFinance(page: Page, roles = ['FINANCE_OFFICER'], options: { stepUpFirst?: boolean } = {}) {
  await mockApi(page, { roles });
  const queries: URLSearchParams[] = [];
  await page.route(/\/api\/v1\/admin\/clinic-payments\/balances(\?.*)?$/, (r) => reply<Data<'/admin/clinic-payments/balances'>>(r, 200, [{ clinic, currency: 'PHP', commission_owed: 4_000, formatted: '₱40.00' }]));
  await page.route(/\/api\/v1\/admin\/clinic-payments(\?.*)?$/, (r) => {
    const query = new URL(r.request().url()).searchParams;
    queries.push(query);
    const view = query.get('view');
    return reply<Row[]>(r, 200, view === 'missing' ? [row({ payment: null, missing_group: 'NO_CONSENT' })]
      : view === 'voided' ? [row({ payment: payment({ voided_at: '2027-01-12T01:00:00Z', void_reason: 'WRONG_AMOUNT' }) })] : [row()]);
  });
  let steppedUp = !options.stepUpFirst;
  const voids: { key: string; body: unknown }[] = [];
  await page.route('**/api/v1/auth/mfa/step-up', (r) => { steppedUp = true; return reply<Data<'/auth/mfa/step-up', 'post'>>(r, 200, { step_up_expires_at: '2027-01-11T04:00:00Z' }); });
  await page.route('**/clinic-payments/*/void', (r) => {
    if (!steppedUp) return reply<null>(r, 401, null, { code: 'STEP_UP_REQUIRED', message: 'Confirm it is you to continue.' });
    voids.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    return reply<Data<'/admin/clinic-payments/{id}/void', 'post'>>(r, 200, payment({ voided_at: '2027-01-12T01:00:00Z', void_reason: 'WRONG_AMOUNT' }));
  });
  await page.goto('/clinic-payments');
  await expect(page.getByRole('heading', { level: 1, name: 'Clinic payments' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('main')).toContainText('where coverage was not confirmed');
  return { queries, voids };
}

test('Finance: balances as owed, the three views, the clinic filter and dates', async ({ page }) => {
  const { queries } = await openFinance(page);
  const balances = page.getByRole('region', { name: 'Commission owed by clinics' });
  await expect(balances).toContainText('Santos Family Clinic: ₱40.00 owed');
  await expect(balances).toContainText('is not money received');
  const visitCard = page.getByRole('region', { name: 'Visit MC-TEST01' });
  await expect(visitCard).toContainText('₱400.00 (Clinic discount)');
  await expect(visitCard).toContainText('Commission owed');
  await expect(visitCard.getByRole('link')).toHaveCount(0); // Finance cannot open the clinic's visit
  await clean(page);

  await page.getByLabel('Show', { exact: true }).selectOption('voided');
  await expect(visitCard).toContainText('Wrong amount');
  await expect(visitCard).toContainText('Commission reversed');
  await expect(page.getByRole('button', { name: /Void record/ })).toHaveCount(0);
  await page.getByLabel('Show', { exact: true }).selectOption('missing');
  await expect(visitCard).toContainText('Patient has not agreed to pay in the app');
  await clean(page);

  await balances.getByRole('button', { name: 'Show only this clinic: Santos Family Clinic' }).click();
  await expect.poll(() => queries.at(-1)?.get('clinic_id')).toBe(clinic.id);
  await page.getByLabel('From').fill('2027-01-11');
  await page.getByLabel('To').fill('2027-01-12');
  await expect.poll(() => queries.at(-1)?.get('to')).toBe('2027-01-12');
  expect(queries.at(-1)!.get('from')).toBe('2027-01-11');
  await page.getByLabel('To').fill('2027-01-01');
  await expect(page.getByText('on or after the start day')).toBeVisible();
  await page.getByRole('button', { name: 'Show all clinics' }).click();
  expect(new URL(page.url()).search).toBe('');
});

test('Finance voids a record with a reason and a fresh code', async ({ page }) => {
  const { voids } = await openFinance(page, ['FINANCE_OFFICER'], { stepUpFirst: true });
  await page.getByRole('button', { name: 'Void record for visit MC-TEST01' }).click();
  const dialog = page.getByRole('dialog', { name: 'Void this record?' });
  await dialog.getByRole('button', { name: 'Void record' }).click();
  await expect(dialog).toContainText('Choose a reason.');
  expect(voids).toHaveLength(0);
  await dialog.getByLabel('Reason').selectOption('WRONG_AMOUNT');
  await clean(page);
  await dialog.getByRole('button', { name: 'Void record' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('6-digit code').fill('123456');
  await stepUp.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Voided the record for visit MC-TEST01.')).toBeVisible();
  expect(voids).toHaveLength(1);
  expect(voids[0].body).toEqual({ reason: 'WRONG_AMOUNT' });
  expect(voids[0].key).toBeTruthy();
});

for (const role of ['ADMIN', 'SUPPORT_AGENT']) {
  test(`${role} reads the records but has no void button`, async ({ page }) => {
    await openFinance(page, [role]);
    await expect(page.getByRole('region', { name: 'Visit MC-TEST01' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Void/ })).toHaveCount(0);
  });
}

test('an unanswered void repeats the same request; its reason never reaches another record', async ({ page }) => {
  await openFinance(page);
  const OTHER = '01a1ef01-0000-7000-8000-00000000c002';
  await page.route(/\/api\/v1\/admin\/clinic-payments(\?.*)?$/, (r) => reply<Row[]>(r, 200, [row(), row({ reference_code: 'MC-TEST02', payment: payment({ id: OTHER }) })]));
  const sent: { url: string; key: string; body: unknown }[] = [];
  await page.route('**/clinic-payments/*/void', (r) => {
    sent.push({ url: r.request().url(), key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    return reply<null>(r, 500, null, { code: 'SERVER_ERROR' });
  });
  await page.getByRole('button', { name: 'Refresh' }).click();
  const dialog = page.getByRole('dialog', { name: 'Void this record?' });
  const open = (ref: string) => page.getByRole('button', { name: `Void record for visit ${ref}` }).click();

  await open('MC-TEST01');
  await dialog.getByLabel('Reason').selectOption('WRONG_AMOUNT');
  await dialog.getByRole('button', { name: 'Void record' }).click();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).toEqual(sent[0]);
  await expect(dialog.getByRole('button', { name: 'Try again' })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await open('MC-TEST02');
  await expect(dialog.getByLabel('Reason')).toHaveValue('');
  await dialog.getByRole('button', { name: 'Void record' }).click();
  await expect(dialog).toContainText('Choose a reason.');
  expect(sent).toHaveLength(2);
  await dialog.getByLabel('Reason').selectOption('WRONG_VISIT');
  await dialog.getByRole('button', { name: 'Void record' }).click();
  await expect.poll(() => sent.length).toBe(3);
  expect(sent[2].body).toEqual({ reason: 'WRONG_VISIT' });
  expect(sent[2].url).toContain(OTHER);
});

test('a conflict of interest is explained on the screen', async ({ page }) => {
  await openFinance(page);
  await page.route('**/clinic-payments/*/void', (r) => reply<null>(r, 403, null, { code: 'FORBIDDEN', reason_code: 'conflict_of_interest', message: 'Someone else must void this record.' }));
  await page.getByRole('button', { name: 'Void record for visit MC-TEST01' }).click();
  await page.getByRole('dialog').getByLabel('Reason').selectOption('OTHER');
  await page.getByRole('dialog').getByRole('button', { name: 'Void record' }).click();
  await expect(page.getByText('Someone else must void this record. Your request changed nothing.')).toBeVisible();
});

test('a list row filters by its clinic even when nobody owes commission', async ({ page }) => {
  const { queries } = await openFinance(page);
  await page.route(/\/api\/v1\/admin\/clinic-payments\/balances(\?.*)?$/, (r) => reply<Data<'/admin/clinic-payments/balances'>>(r, 200, []));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('No clinic owes commission.')).toBeVisible();
  await page.getByRole('button', { name: `Show only this clinic: ${clinic.name} (from visit MC-TEST01)` }).click();
  await expect.poll(() => queries.at(-1)?.get('clinic_id')).toBe(clinic.id);
  await expect(page.getByRole('button', { name: 'Show all clinics' })).toBeVisible();
});

test('balances go back when the last page empties, instead of saying nobody owes', async ({ page }) => {
  await openFinance(page);
  let pages = 2;
  await page.route(/\/api\/v1\/admin\/clinic-payments\/balances(\?.*)?$/, (r) => {
    const n = Number(new URL(r.request().url()).searchParams.get('page'));
    return reply<Data<'/admin/clinic-payments/balances'>>(r, 200, n > pages ? [] : [{ clinic, currency: 'PHP', commission_owed: n * 100, formatted: `₱${n}.00` }], { meta: { page: n, per_page: 25, total: pages, last_page: pages } });
  });
  await page.getByRole('button', { name: 'Refresh' }).click();
  const balances = page.getByRole('region', { name: 'Commission owed by clinics' });
  await balances.getByRole('button', { name: 'Next' }).click();
  await expect(balances).toContainText('₱2.00 owed');
  pages = 1;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(balances).toContainText('₱1.00 owed');
  await expect(balances).not.toContainText('No clinic owes commission.');
});

test('a clinic manager reads but cannot void, and can open the visit', async ({ page }) => {
  await openFinance(page, ['CLINIC_MANAGER']);
  await expect(page.getByRole('link', { name: 'Open visit MC-TEST01' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Void/ })).toHaveCount(0);
});

test('clinic staff have no page for it: no link, and a plain refusal', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.goto('/clinic-payments');
  await expect(page.getByText('You do not have permission to view clinic payments.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Clinic payments' })).toHaveCount(0);
});

test('loading, empty and error states', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  let fail = true;
  await page.route(/\/api\/v1\/admin\/clinic-payments(\/balances)?(\?.*)?$/, (r) => fail ? reply<null>(r, 500, null, { code: 'SERVER_ERROR' }) : reply<Data<'/admin/clinic-payments/balances'>>(r, 200, []));
  await page.goto('/clinic-payments');
  await expect(page.getByText('Something went wrong on our side. Please try again.').first()).toBeVisible({ timeout: 60_000 });
  await clean(page);
  fail = false;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('No recorded payments match these filters.')).toBeVisible();
  await expect(page.getByText('No clinic owes commission.')).toBeVisible();
});

test('reports: desk payments are shown apart, commission as owed and not received', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.goto('/reports');
  const region = page.getByRole('region', { name: 'Paid at clinics (HMO visits)' });
  await expect(region).toContainText('₱1,170.00', { timeout: 60_000 });
  await expect(region).toContainText('Commission owed (not received)');
  await expect(region).toContainText('not money received');
  await clean(page);
});
