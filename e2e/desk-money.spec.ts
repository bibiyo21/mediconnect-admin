import { expect, test, type Page, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi, operationalReport } from './helpers';
import { type Data, type Schema } from '../tests/contract';

/** Booking fees increment 14 in the console (docs/decisions/booking-fees-wording-5.md, "Clinic console"). */

type Detail = Data<'/appointments/{id}'>;
type Refund = NonNullable<Detail['desk_refunds']>[number];
type Ack = Schema<'PaymentAcknowledgementResource'>;
const reply = <T = never,>(r: Route, status: number, data: NoInfer<T>, extra: object = {}) => r.fulfill({
  status, contentType: 'application/json', body: JSON.stringify({ success: status < 400, data, meta: { page: 1, per_page: 25, total: 1, last_page: 1 }, message: null, errors: {}, ...extra }),
});
const refuse = (r: Route, status: number, reason_code: string, message = 'x') => reply<null>(r, status, null, { code: status === 403 ? 'FORBIDDEN' : 'CONFLICT', reason_code, message });

const peso = (amount: number) => ({ amount, currency: 'PHP' });
const PAYMENT_ID = '01a1ef01-0000-7000-8000-00000000c101';
const REFUND_ID = '01a1ef01-0000-7000-8000-00000000d101';
const OTHER_REFUND_ID = '01a1ef01-0000-7000-8000-00000000d102';
const entry = { id: PAYMENT_ID, amount_collected: 20_000, currency: 'PHP', method: 'CASH' as const, recorded_at: '2027-01-11T03:00:00Z' };

const visit = (extra: Partial<Detail> = {}): Detail => ({
  ...appointment, status: 'COMPLETED', needs_rescheduling: false, has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false, history: [], reschedule_proposal: null,
  allowed_actions: [], doctor_service_mode_id: 'mode1', clinic_payment: null, coverage: null, due_at_clinic: peso(30_000), desk_payments: [entry], ...extra,
});
const refund = (extra: Partial<Refund> = {}): Refund => ({
  id: REFUND_ID, clinic_payment_id: PAYMENT_ID, amount: 5_000, currency: 'PHP', method: 'CASH', reason: 'OVERCHARGED', status: 'REQUESTED', requested_at: '2027-01-11T04:00:00Z', decided_at: null, allowed_actions: [], ...extra,
});

async function openVisit(page: Page, extra: Partial<Detail> = {}, roles = ['CLINIC_STAFF']) {
  await mockApi(page, { roles });
  let current = visit(extra);
  const server = { reads: 0, set: (next: Partial<Detail>) => { current = visit(next); } };
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => {
    server.reads += 1;
    return reply<Detail>(r, 200, current);
  });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  return server;
}

async function posts(page: Page, url: string, answer: (r: Route, n: number) => Promise<void>) {
  const sent: { key: string; body: unknown; url: string }[] = [];
  await page.route(url, (r) => {
    sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON(), url: r.request().url() });
    return answer(r, sent.length);
  });
  return sent;
}

const card = (page: Page) => page.getByRole('region', { name: 'Payment at the clinic' });
const given = (page: Page) => card(page).getByRole('list', { name: 'Money given back' }).getByRole('listitem');
const clean = async (page: Page) => {
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
};

test.describe('lawful discount', () => {
  const discounted: Partial<Detail> = {
    due_at_clinic: peso(20_000), discounted_at_clinic: peso(10_000),
    lawful_discount: { id: 'ld1', kind: 'PWD', amount: 10_000, currency: 'PHP', recorded_at: '2027-01-11T05:00:00Z' },
  };
  const made: Data<'/appointments/{id}/lawful-discount', 'post'> = { id: 'ld1', appointment_id: APPOINTMENT_ID, kind: 'PWD', amount: 10_000, currency: 'PHP', recorded_at: '2027-01-11T05:00:00Z', voided_at: null, void_reason: null };
  const fill = async (page: Page) => {
    await card(page).getByRole('button', { name: 'Record a discount' }).click();
    const dialog = page.getByRole('dialog', { name: 'Record a discount' });
    await dialog.getByLabel('Kind of discount').selectOption('PWD');
    await dialog.getByLabel('Discount amount').fill('100');
    await dialog.getByLabel('I checked the ID.').check();
    return dialog;
  };

  test('record by keyboard: the texts, the checks, one request, and the kind stays out of the title and address', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['record_clinic_payment', 'record_lawful_discount'] });
    const sent = await posts(page, '**/lawful-discount', (r) => { server.set(discounted); return reply<typeof made>(r, 201, made); });
    await card(page).getByRole('button', { name: 'Record a discount' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Record a discount' });
    await expect(dialog.getByLabel('Kind of discount').getByRole('option')).toHaveText(['Choose the kind', 'Senior citizen', 'Person with disability (PWD)']);
    await expect(dialog.getByLabel('Discount amount')).toHaveAccessibleDescription('The amount you worked out. MediConnect does not calculate it.');
    await expect(dialog.getByLabel('Discount amount')).toHaveValue('');
    await expect(dialog.getByLabel('I checked the ID.')).toHaveAccessibleDescription('Do not write the ID number anywhere here.');
    await expect(dialog).toContainText('A discount is not a payment. Your clinic cannot undo this. Only MediConnect Finance can correct it later.');
    await expect(dialog).not.toContainText('%');
    const submit = dialog.getByRole('button', { name: 'Record discount' });
    await submit.click();
    await expect(dialog).toContainText('Choose the kind of discount.');
    await expect(dialog).toContainText('Check the ID before you record the discount.');
    await dialog.getByLabel('Kind of discount').selectOption('PWD');
    await dialog.getByLabel('Discount amount').fill('300.01');
    await submit.click();
    await expect(dialog).toContainText('Record no more than is still due.');
    expect(sent).toHaveLength(0);
    await dialog.getByLabel('Discount amount').fill('100');
    await dialog.getByLabel('I checked the ID.').check();
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
    await submit.dblclick();
    await expect(card(page)).toContainText('Recorded a discount of ₱100.00.');
    await expect(card(page)).toContainText('PWD discount, Jan 11, 2027, 1:00 PM: ₱100.00');
    await expect(card(page)).toContainText('Still to collect: ₱200.00');
    await expect(card(page).getByRole('button', { name: 'Record a discount' })).toHaveCount(0);
    expect(sent).toHaveLength(1);
    expect(sent[0].key).toBeTruthy();
    expect(sent[0].body).toEqual({ kind: 'PWD', amount: 10_000, id_checked: true });
    expect(await page.title()).not.toMatch(/PWD|Senior|disab/i);
    expect(page.url()).not.toMatch(/PWD|Senior|discount/i);
    await clean(page);
  });

  test('a lost answer: the visit is read, and the retry repeats the request', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['record_lawful_discount'] });
    const sent = await posts(page, '**/lawful-discount', (r, n) => n === 1 ? r.abort('connectionreset') : reply<typeof made>(r, 201, made));
    const dialog = await fill(page);
    const before = server.reads;
    await dialog.getByRole('button', { name: 'Record discount' }).click();
    await expect(card(page)).toContainText('We got no answer, so we do not know if your discount was saved.');
    await expect.poll(() => server.reads).toBeGreaterThan(before);
    await expect(card(page).getByRole('button', { name: 'Record a discount' })).toHaveCount(0);
    await clean(page);
    await card(page).getByRole('button', { name: 'Try recording again' }).click();
    await expect(dialog.getByLabel('Discount amount')).toHaveValue('100.00');
    await expect(dialog.getByLabel('Kind of discount')).toBeDisabled();
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(card(page)).toContainText('Recorded a discount of ₱100.00.');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  test('somebody recorded one meanwhile', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['record_lawful_discount'] });
    await posts(page, '**/lawful-discount', (r) => { server.set(discounted); return refuse(r, 409, 'already_recorded', 'A lawful discount is already recorded for this visit.'); });
    const dialog = await fill(page);
    await dialog.getByRole('button', { name: 'Record discount' }).click();
    await expect(card(page)).toContainText('A discount is already recorded for this visit. Your request changed nothing.');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('desk refunds', () => {
  const answered = (extra: Partial<Schema<'ClinicRefundResource'>> = {}): Schema<'ClinicRefundResource'> => ({
    id: REFUND_ID, appointment_id: APPOINTMENT_ID, clinic_payment_id: PAYMENT_ID, amount: 5_000, currency: 'PHP', method: 'CASH', reason: 'OVERCHARGED', status: 'REQUESTED', requested_at: '2027-01-11T04:00:00Z', decided_at: null, ...extra,
  });

  test('ask for money back: the form, a lost answer and one key', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['request_desk_refund'] });
    const sent = await posts(page, '**/desk-refunds', (r, n) => {
      if (n === 1) return r.abort('connectionreset');
      server.set({ desk_refunds: [refund({ amount: 20_000, allowed_actions: ['withdraw'] })], allowed_actions: ['request_desk_refund', 'reject_desk_refund'] });
      return reply<Schema<'ClinicRefundResource'>>(r, 201, answered({ amount: 20_000 }));
    });
    await card(page).getByRole('button', { name: /^Ask for money back/ }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Ask for money back' });
    await expect(dialog.getByLabel('Reason').getByRole('option')).toHaveText(['Choose a reason', 'The patient was charged too much', 'The patient paid twice', 'A discount was due', 'The service was not given', 'Other reason']);
    await expect(dialog).toContainText('A clinic manager who did not ask for this must approve it. Give the money back only after the approval.');
    await expect(dialog.getByLabel('Amount to give back')).toHaveValue('');
    const submit = dialog.getByRole('button', { name: 'Ask for money back' });
    await submit.click();
    await expect(dialog).toContainText('Say how it is given back.');
    await dialog.getByLabel('Amount to give back').fill('200');
    await dialog.getByLabel('How it is given back').selectOption('CASH');
    await dialog.getByLabel('Reason').selectOption('OVERCHARGED');
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
    await submit.click();
    await expect(card(page)).toContainText('We got no answer, so we do not know if your request was saved.');
    await card(page).getByRole('button', { name: 'Try asking again' }).click();
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(card(page)).toContainText('Waiting for approval: give back ₱200.00');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0].body).toEqual({ clinic_payment_id: PAYMENT_ID, amount: 20_000, method: 'CASH', reason: 'OVERCHARGED' });
    // Everything of this payment is asked back: nothing more to ask.
    await expect(card(page).getByRole('button', { name: /^Ask for money back/ })).toHaveCount(0);
    await clean(page);
  });

  test('more than is left: the server’s words on the field', async ({ page }) => {
    await openVisit(page, { allowed_actions: ['request_desk_refund'] });
    await posts(page, '**/desk-refunds', (r) => reply<null>(r, 422, null, { code: 'VALIDATION_ERROR', errors: { amount: ['No more than was collected and not yet given back or asked back.'] } }));
    await card(page).getByRole('button', { name: /^Ask for money back/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Ask for money back' });
    await dialog.getByLabel('Amount to give back').fill('900');
    await dialog.getByLabel('How it is given back').selectOption('CASH');
    await dialog.getByLabel('Reason').selectOption('PAID_TWICE');
    await dialog.getByRole('button', { name: 'Ask for money back' }).click();
    await expect(dialog.getByLabel('Amount to give back')).toHaveAccessibleDescription('No more than was collected and not yet given back or asked back.');
  });

  test('two waiting requests from two people: the buttons are each row’s own', async ({ page }) => {
    // The visit-wide actions say "approve" because of the other person's request; the asker's row offers Withdraw only.
    await openVisit(page, {
      allowed_actions: ['approve_desk_refund', 'reject_desk_refund'],
      desk_refunds: [
        refund({ allowed_actions: ['withdraw'] }), refund({ id: OTHER_REFUND_ID, amount: 7_000, allowed_actions: ['approve', 'reject'] }),
        // No list on the row, or an empty one: no buttons, whatever the visit-wide actions say.
        refund({ id: '01a1ef01-0000-7000-8000-00000000d103', amount: 1_000, allowed_actions: undefined }), refund({ id: '01a1ef01-0000-7000-8000-00000000d104', amount: 1_000, allowed_actions: [] }),
      ],
    }, ['CLINIC_MANAGER']);
    await expect(given(page)).toHaveCount(4);
    await expect(given(page).nth(2).getByRole('button')).toHaveCount(0);
    await expect(given(page).nth(3).getByRole('button')).toHaveCount(0);
    await expect(given(page).nth(0).getByRole('button')).toHaveText(['Withdraw']);
    await expect(given(page).nth(1).getByRole('button')).toHaveText(['Approve', 'Reject']);
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
  });

  test('approve: the question, a lost answer read first, the same key again', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['approve_desk_refund', 'reject_desk_refund'], desk_refunds: [refund({ allowed_actions: ['approve', 'reject'] })] }, ['CLINIC_MANAGER']);
    const sent = await posts(page, '**/clinic-refunds/*/approve', (r, n) => {
      if (n === 1) return r.abort('connectionreset');
      server.set({ desk_refunds: [refund({ status: 'APPROVED', decided_at: '2027-01-11T05:00:00Z' })], returned_at_clinic: peso(5_000), due_at_clinic: peso(35_000) });
      return reply<Schema<'ClinicRefundResource'>>(r, 200, answered({ status: 'APPROVED', decided_at: '2027-01-11T05:00:00Z' }));
    });
    await given(page).getByRole('button', { name: /^Approve/ }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Approve giving back ₱50.00?' });
    await expect(dialog).toContainText('This records that your clinic gives the money back. MediConnect moves no money. This cannot be undone.');
    await clean(page);
    const before = server.reads;
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(card(page)).toContainText('We got no answer, so we do not know if your approval was saved.');
    await expect.poll(() => server.reads).toBeGreaterThan(before);
    await expect(given(page).getByRole('button')).toHaveCount(0);
    await card(page).getByRole('button', { name: 'Try approving again' }).click();
    await expect(card(page)).toContainText('Approved: give back ₱50.00.');
    await expect(card(page)).toContainText('Still to collect: ₱350.00');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0].key).toBeTruthy();
  });

  test('approving one’s own request is refused in plain words', async ({ page }) => {
    const server = await openVisit(page, { allowed_actions: ['approve_desk_refund'], desk_refunds: [refund({ allowed_actions: ['approve'] })] }, ['CLINIC_MANAGER']);
    await posts(page, '**/clinic-refunds/*/approve', (r) => { server.set({ desk_refunds: [refund({ allowed_actions: ['withdraw'] })] }); return refuse(r, 403, 'same_person'); });
    await given(page).getByRole('button', { name: /^Approve/ }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
    await expect(card(page)).toContainText('You asked for this, so someone else must approve it. Your request changed nothing.');
    await expect(given(page).getByRole('button')).toHaveText(['Withdraw']);
  });

  test('a lost answer to a withdrawal: read first, then the same request again', async ({ page }) => {
    await openVisit(page, { allowed_actions: ['reject_desk_refund'], desk_refunds: [refund({ allowed_actions: ['withdraw'] })] });
    const sent = await posts(page, '**/clinic-refunds/*/reject', (r, n) => n === 1
      ? r.abort('connectionreset')
      : reply<Schema<'ClinicRefundResource'>>(r, 200, answered({ status: 'REJECTED', decided_at: '2027-01-11T05:00:00Z' })));
    await given(page).getByRole('button', { name: /^Withdraw/ }).click();
    await expect(card(page)).toContainText('We got no answer, so we do not know if your answer was saved.');
    await card(page).getByRole('button', { name: 'Try that again' }).click();
    await expect(card(page)).toContainText('Not given back: ₱50.00. The request is closed.');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  });

  for (const [name, list] of [['Withdraw', ['withdraw']], ['Reject', ['approve', 'reject']]] as const) {
    test(`${name.toLowerCase()} sends one request from the button`, async ({ page }) => {
      const server = await openVisit(page, { allowed_actions: ['reject_desk_refund'], desk_refunds: [refund({ allowed_actions: [...list] })] });
      const sent = await posts(page, '**/clinic-refunds/*/reject', (r) => {
        server.set({ desk_refunds: [refund({ status: 'REJECTED', decided_at: '2027-01-11T05:00:00Z' })] });
        return reply<Schema<'ClinicRefundResource'>>(r, 200, answered({ status: 'REJECTED', decided_at: '2027-01-11T05:00:00Z' }));
      });
      await given(page).getByRole('button', { name: new RegExp(`^${name}`) }).dblclick();
      await expect(card(page)).toContainText('Not given back: ₱50.00. The request is closed.');
      await expect(given(page)).toContainText('Rejected: give back ₱50.00');
      await expect(given(page).getByRole('button')).toHaveCount(0);
      expect(sent).toHaveLength(1);
      expect(sent[0].key).toBeTruthy();
    });
  }
});

test.describe('lists', () => {
  const where = {
    appointment_id: APPOINTMENT_ID, reference_code: 'MC-TEST01', clinic: { id: appointment.location.clinic_id, name: 'Santos Family Clinic' },
    location: { id: appointment.location.id, name: 'Makati branch' }, starts_at: appointment.starts_at, timezone: 'Asia/Manila',
  };
  const refundRow: Data<'/admin/clinic-refunds'>[number] = {
    ...where,
    refund: { id: REFUND_ID, appointment_id: APPOINTMENT_ID, clinic_payment_id: PAYMENT_ID, amount: 5_000, currency: 'PHP', method: 'CASH', reason: 'PAID_TWICE', status: 'REQUESTED', requested_at: '2027-01-11T04:00:00Z', decided_at: null },
  };
  const discount: Schema<'LawfulDiscountResource'> = { id: 'ld1', appointment_id: APPOINTMENT_ID, kind: 'SENIOR_CITIZEN', amount: 10_000, currency: 'PHP', recorded_at: '2027-01-11T05:00:00Z', voided_at: null, void_reason: null };
  const card1 = (page: Page) => page.getByRole('region', { name: 'Visit MC-TEST01' });

  test('Desk refunds: a manager reads them, filters by state and opens the visit', async ({ page }) => {
    await mockApi(page, { roles: ['CLINIC_MANAGER'] });
    const queries: URLSearchParams[] = [];
    let state: 'ok' | 'error' = 'error';
    await page.route(/\/api\/v1\/admin\/clinic-refunds(\?.*)?$/, (r) => {
      const query = new URL(r.request().url()).searchParams;
      queries.push(query);
      if (state === 'error') return reply<null>(r, 500, null, { code: 'SERVER_ERROR' });
      return reply<Data<'/admin/clinic-refunds'>>(r, 200, query.get('status') === 'APPROVED' ? [] : [refundRow]);
    });
    await page.goto('/clinic-payments/desk-refunds');
    await expect(page.getByRole('heading', { level: 1, name: 'Desk refunds' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('Something went wrong on our side.')).toBeVisible();
    state = 'ok';
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(card1(page)).toContainText('Santos Family Clinic, Makati branch');
    await expect(card1(page)).toContainText('₱50.00');
    await expect(card1(page)).toContainText('The patient paid twice');
    await expect(card1(page)).toContainText('Waiting for approval');
    await expect(card1(page)).not.toContainText('Testa');
    await expect(card1(page).getByRole('link', { name: 'Open visit MC-TEST01' })).toHaveAttribute('href', `/appointments/${APPOINTMENT_ID}`);
    await clean(page);
    await page.getByLabel('State').selectOption('APPROVED');
    await expect(page.getByText('No desk refunds in this state.')).toBeVisible();
    expect(queries.at(-1)!.get('status')).toBe('APPROVED');
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
  });

  test('Discounts: Finance voids one with a step-up, one key for both sends', async ({ page }) => {
    await mockApi(page, { roles: ['FINANCE_OFFICER'] });
    let row: Data<'/admin/clinic-discounts'>[number] = { ...where, discount };
    await page.route(/\/api\/v1\/admin\/clinic-discounts(\?.*)?$/, (r) => reply<Data<'/admin/clinic-discounts'>>(r, 200, [row]));
    let steppedUp = false;
    await page.route('**/api/v1/auth/mfa/step-up', (r) => { steppedUp = true; return reply<Data<'/auth/mfa/step-up', 'post'>>(r, 200, { step_up_expires_at: '2027-01-11T06:00:00Z' }); });
    const sent = await posts(page, '**/clinic-discounts/*/void', (r) => {
      if (!steppedUp) return reply<null>(r, 401, null, { code: 'STEP_UP_REQUIRED', message: 'Confirm it is you to continue.' });
      row = { ...where, discount: { ...discount, voided_at: '2027-01-12T01:00:00Z', void_reason: 'WRONG_VISIT' } };
      return reply<Schema<'LawfulDiscountResource'>>(r, 200, row.discount);
    });
    await page.goto('/clinic-payments/discounts');
    await expect(card1(page)).toContainText('Senior citizen discount', { timeout: 60_000 });
    await expect(card1(page)).not.toContainText('Testa');
    await expect(card1(page).getByRole('link')).toHaveCount(0);
    expect(await page.title()).not.toMatch(/Senior|PWD/i);
    await card1(page).getByRole('button', { name: 'Void discount for visit MC-TEST01' }).click();
    const dialog = page.getByRole('dialog', { name: 'Void discount' });
    await expect(dialog).toContainText('What is still to collect rises again.');
    await expect(dialog.getByLabel('Reason').getByRole('option')).toHaveText(['Choose a reason', 'Wrong amount', 'Wrong visit', 'Other reason']);
    await dialog.getByRole('button', { name: 'Void discount' }).click();
    await expect(dialog).toContainText('Choose a reason.');
    await dialog.getByLabel('Reason').selectOption('WRONG_VISIT');
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
    await dialog.getByRole('button', { name: 'Void discount' }).click();
    const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
    await stepUp.getByLabel('6-digit code').fill('123456');
    await stepUp.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText('Voided the discount for visit MC-TEST01.')).toBeVisible();
    await expect(card1(page)).toContainText('Voided');
    await expect(card1(page).getByRole('button', { name: /Void/ })).toHaveCount(0);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0].body).toEqual({ reason: 'WRONG_VISIT' });
    await clean(page);
  });

  test('Clinic payments links both; a manager cannot void; staff are told no', async ({ page }) => {
    await mockApi(page, { roles: ['CLINIC_MANAGER'] });
    await page.route(/\/api\/v1\/admin\/clinic-payments\/balances(\?.*)?$/, (r) => reply<Data<'/admin/clinic-payments/balances'>>(r, 200, []));
    await page.route(/\/api\/v1\/admin\/clinic-payments(\?.*)?$/, (r) => reply<Data<'/admin/clinic-payments'>>(r, 200, []));
    await page.route(/\/api\/v1\/admin\/clinic-discounts(\?.*)?$/, (r) => reply<Data<'/admin/clinic-discounts'>>(r, 200, [{ ...where, discount }]));
    await page.goto('/clinic-payments');
    await expect(page.getByRole('link', { name: 'Desk refunds' })).toHaveAttribute('href', '/clinic-payments/desk-refunds', { timeout: 60_000 });
    await page.getByRole('link', { name: 'Discounts' }).click();
    await expect(card1(page)).toContainText('₱100.00');
    await expect(card1(page).getByRole('button', { name: /Void/ })).toHaveCount(0);
    await mockApi(page, { roles: ['CLINIC_STAFF'] });
    await page.reload();
    await expect(page.getByText('You do not have permission to view clinic payments.')).toBeVisible();
  });
});

test('the report shows money given back, and says collected includes it only beside a collected figure', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  const money = operationalReport.money!;
  let paid = money.clinic_payments;
  await page.route(/\/api\/v1\/admin\/reports(\?.*)?$/, (r) => reply<Data<'/admin/reports'>>(r, 200, {
    ...operationalReport, money: { ...money, clinic_payments: paid, clinic_refunds: [{ currency: 'PHP', count: 1, amount: 5_000, formatted: '₱50.00' }] },
  }));
  await page.goto('/reports');
  const region = page.getByRole('region', { name: 'Paid at clinics' });
  await expect(region).toContainText('Given back at the desk: ₱50.00. Collected still includes it.', { timeout: 60_000 });
  await clean(page);
  paid = [];
  await page.reload();
  await expect(region).toContainText('Given back at the desk: ₱50.00');
  await expect(region).not.toContainText('Collected still includes it.');
});

test.describe('payment acknowledgement', () => {
  const notice = 'This is an acknowledgement of payment. It is not an official receipt.';
  const ack: Ack = {
    number: 'MC-TEST01-PA', official_receipt: false, notice, appointment_id: APPOINTMENT_ID, clinic: { name: 'Santos Family Clinic' }, location: { name: 'Makati branch' }, service: { name: 'Consultation' },
    visit_starts_at: appointment.starts_at, timezone: 'Asia/Manila', currency: 'PHP',
    payments: [{ channel: 'ONLINE', amount: 10_000, method: 'GCASH', paid_at: '2027-01-10T01:00:00Z' }, { channel: 'CLINIC', amount: 20_000, method: 'CASH', paid_at: '2027-01-11T03:00:00Z' }],
    discounts: [{ kind: 'SENIOR_CITIZEN', amount: 5_000, recorded_at: '2027-01-11T05:00:00Z' }],
    given_back: [{ channel: 'CLINIC', amount: 2_000, method: 'CASH', at: '2027-01-11T06:00:00Z' }],
    total_paid: 28_000, total_discounted: 5_000, total_given_back: 2_000, due_at_clinic: 17_000,
  };

  test('open it from the visit, read it and print it', async ({ page }) => {
    await openVisit(page);
    await page.route('**/payment-acknowledgement', (r) => reply<Data<'/appointments/{id}/payment-acknowledgement'>>(r, 200, ack));
    await page.getByRole('link', { name: 'Payment acknowledgement' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Payment acknowledgement' })).toBeVisible({ timeout: 60_000 });
    const paper = page.locator('#content section.card');
    await expect(paper.locator('p').first()).toHaveText(notice);
    await expect(paper.locator('p').last()).toHaveText('Ask the clinic for an official receipt.');
    await expect(paper).toContainText('MC-TEST01-PA');
    await expect(page.getByRole('list', { name: 'Paid online' })).toContainText('GCash');
    await expect(page.getByRole('list', { name: 'Paid at the clinic' })).toContainText('₱200.00');
    await expect(page.getByRole('list', { name: 'Discount' })).toContainText('Senior citizen discount');
    await expect(page.getByRole('list', { name: 'Given back' })).toContainText('₱20.00');
    await expect(paper).toContainText('Total paid');
    await expect(paper).toContainText('₱280.00');
    await expect(paper).toContainText('Still to pay at the clinic');
    await expect(paper).not.toContainText(/invoice|Testa/i);
    expect(await page.title()).not.toMatch(/Senior|PWD/i);
    await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
    await page.getByRole('button', { name: 'Print' }).press('Enter');
    await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');
    await page.setViewportSize({ width: 320, height: 720 });
    await clean(page);
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByRole('button', { name: 'Print' })).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
    await expect(paper).toBeVisible();
  });

  test('nothing paid, and an error that can be tried again', async ({ page }) => {
    await mockApi(page, { roles: ['CLINIC_STAFF'] });
    let answer: 'error' | 'nothing' = 'error';
    await page.route('**/payment-acknowledgement', (r) => answer === 'error'
      ? reply<null>(r, 500, null, { code: 'SERVER_ERROR' })
      : refuse(r, 409, 'nothing_paid', 'Nothing has been paid for this visit yet.'));
    await page.goto(`/appointments/${APPOINTMENT_ID}/acknowledgement`);
    await expect(page.getByText('Something went wrong on our side.')).toBeVisible({ timeout: 60_000 });
    answer = 'nothing';
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Nothing has been paid for this visit yet.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print' })).toHaveCount(0);
    await clean(page);
  });

  test('no button where nothing was paid', async ({ page }) => {
    await openVisit(page, { desk_payments: undefined, due_at_clinic: peso(50_000) });
    await expect(page.getByRole('link', { name: 'Payment acknowledgement' })).toHaveCount(0);
  });
});
