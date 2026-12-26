import { expect, test, type Page, type Request } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data } from '../tests/contract';

/** The clinic cancels a booked visit (docs/decisions/booking-fees-wording-4.md, last part). */

type Detail = Data<'/appointments/{id}'>;
const booked: Detail = { ...appointment, needs_rescheduling: false, history: [], doctor_service_mode_id: 'mode1', reschedule_proposal: null, allowed_actions: ['cancel', 'propose_reschedule'], coverage: null, clinic_payment: null };
const proposal = { id: '01a1ef01-0000-7000-8000-0000000000e1', starts_at: '2027-01-12T02:00:00Z', proposed_by: 'CLINIC', expires_at: '2027-01-10T02:00:00Z' } as NonNullable<Detail['reschedule_proposal']>;

const DETAIL_URL = /\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/;
const CANCEL_URL = /\/appointments\/[^/]+\/cancel$/;
const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const ok = <T,>(data: NoInfer<T>) => json(200, { success: true, data, meta: {}, message: null });
const error = (status: number, code: string, more: object = {}) => json(status, { success: false, message: 'x', errors: {}, code, request_id: null, ...more });

const ON_REASON = 'If the patient paid online, a refund request goes to MediConnect Finance.';
const BY_PATIENT = 'This counts as a cancel by the patient. The reservation fee may be kept under the terms the patient accepted.';

/** The visit as the server holds it: `visit.now` is what the next read answers. */
async function openVisit(page: Page, over: Partial<Detail> = {}, answer: (n: number, visit: { now: Detail }) => 'apply' | 'drop' | ReturnType<typeof json> = () => 'apply') {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  const visit = { now: { ...booked, ...over } as Detail };
  const sent: Request[] = [];
  let calls = 0;
  await page.route(DETAIL_URL, (r) => r.fulfill(ok<Detail>(visit.now)));
  await page.route(CANCEL_URL, (r) => {
    sent.push(r.request());
    const a = answer(++calls, visit);
    if (a === 'drop') return r.abort('connectionreset');
    if (a !== 'apply') return r.fulfill(a);
    visit.now = { ...visit.now, status: 'CANCELLED', allowed_actions: [], reschedule_proposal: null };
    return r.fulfill(ok<Data<'/appointments/{id}/cancel', 'post'>>(visit.now));
  });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  return { visit, sent };
}

const opener = (page: Page) => page.getByRole('button', { name: 'Cancel visit', exact: true });
const dialogOf = (page: Page) => page.getByRole('dialog', { name: 'Cancel this visit?' });

async function send(page: Page, reason = 'The clinic is closed') {
  await opener(page).click();
  const dialog = dialogOf(page);
  await dialog.getByLabel('Reason').selectOption({ label: reason });
  await dialog.getByRole('button', { name: 'Cancel visit' }).click();
  return dialog;
}

test('cancel a visit: the question, a required reason, the money line, one request', async ({ page }) => {
  const { sent } = await openVisit(page, { allowed_actions: ['cancel', 'propose_reschedule', 'check_in'] });
  await opener(page).click();
  const dialog = dialogOf(page);
  await expect(dialog).toContainText('The visit of Testa Patient on');
  await expect(dialog).toContainText('is cancelled and the time is released. The patient is told. This cannot be undone. To keep the visit, propose a new time instead.');
  await expect(dialog).not.toContainText('reschedule proposal');
  await expect(dialog.getByLabel('Reason')).toHaveValue('');
  await expect(dialog.getByLabel('Reason').getByRole('option')).toHaveText(['Choose a reason', 'The doctor is not available', 'The clinic is closed', 'The patient asked to cancel', 'Other reason']);
  await expect(dialog).not.toContainText(ON_REASON);

  await dialog.getByRole('button', { name: 'Cancel visit' }).click();
  await expect(dialog).toContainText('Choose a reason.');
  await expect(dialog.getByLabel('Reason')).toBeFocused();
  expect(sent).toHaveLength(0);

  await dialog.getByLabel('Reason').selectOption({ label: 'The patient asked to cancel' });
  await expect(dialog).toContainText(BY_PATIENT);
  await expect(dialog).not.toContainText(ON_REASON);
  await dialog.getByLabel('Reason').selectOption({ label: 'The doctor is not available' });
  await expect(dialog).toContainText(ON_REASON);
  await expect(dialog).not.toContainText(BY_PATIENT);

  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.setViewportSize({ width: 320, height: 720 });
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);

  await dialog.getByRole('button', { name: 'Keep visit' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(sent).toHaveLength(0);
  await expectNoHorizontalScroll(page); // still 320 px, with every action button of the visit

  // By keyboard: open, choose, send.
  await opener(page).focus();
  await page.keyboard.press('Enter');
  await dialog.getByLabel('Reason').focus();
  await dialog.getByLabel('Reason').selectOption('DOCTOR_UNAVAILABLE');
  await dialog.getByRole('button', { name: 'Cancel visit' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.outcome')).toHaveText('The visit is cancelled.');
  await expect(page.locator('.outcome')).toBeFocused();
  await expect(page.locator('.badges')).toContainText('Cancelled');
  await expect(opener(page)).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ reason: 'DOCTOR_UNAVAILABLE' });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  await expectNoHorizontalScroll(page);
});

test('an open proposal is said to close, and no new time is suggested', async ({ page }) => {
  await openVisit(page, { allowed_actions: ['cancel', 'withdraw_reschedule'], reschedule_proposal: proposal });
  await opener(page).click();
  await expect(dialogOf(page)).toContainText(/The open reschedule proposal for Jan 12, 2027.* is closed too\./);
  await expect(dialogOf(page)).not.toContainText('propose a new time instead');
});

for (const c of [
  { name: 'HMO', over: { payer_type: 'HMO' } },
  { name: 'free', over: { fee: { amount: 0, currency: 'PHP' } } },
  { name: 'paid at the clinic', over: { due_at_clinic: { amount: 50_000, currency: 'PHP' } } },
] as const) {
  test(`${c.name}: nothing is said about money`, async ({ page }) => {
    await openVisit(page, c.over);
    await opener(page).click();
    for (const reason of ['The clinic is closed', 'The patient asked to cancel']) {
      await dialogOf(page).getByLabel('Reason').selectOption({ label: reason });
      await expect(dialogOf(page)).not.toContainText(/refund|reservation fee|paid online/i);
    }
  });
}

test('not offered without the action, nor beside Decline', async ({ page }) => {
  const { visit } = await openVisit(page, { allowed_actions: ['propose_reschedule'] });
  await expect(page.getByRole('button', { name: 'Review proposal' })).toBeVisible();
  await expect(opener(page)).toHaveCount(0);
  visit.now = { ...booked, status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-10T02:00:00Z', allowed_actions: ['cancel', 'approve', 'decline'] };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('button', { name: 'Decline', exact: true })).toBeVisible();
  await expect(opener(page)).toHaveCount(0);
});

test('a lost answer reads the visit first; a retry repeats the same key and body', async ({ page }) => {
  const { sent } = await openVisit(page, {}, (n) => (n === 1 ? 'drop' : 'apply'));
  await send(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.outcome')).toHaveText('We got no answer from the server. Check the visit below before doing anything else.');
  await expect(page.locator('main')).not.toContainText('The visit is cancelled.');
  await expect(page.getByText('No answer to your cancellation yet.')).toBeVisible();
  await expect(opener(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Try cancellation again' }).click();
  await expect(dialogOf(page).getByLabel('Reason')).toBeDisabled();
  expect(await axeViolations(page)).toEqual([]);
  await dialogOf(page).getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.outcome')).toHaveText('The visit is cancelled.');
  expect(sent).toHaveLength(2);
  expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
  expect(sent[1].postData()).toBe(sent[0].postData());
});

test('a lost answer whose read shows it cancelled says so and sends nothing again', async ({ page }) => {
  const { sent } = await openVisit(page, {}, (_, visit) => {
    visit.now = { ...visit.now, status: 'CANCELLED', allowed_actions: [] };
    return 'drop';
  });
  await send(page);
  await expect(page.locator('.outcome')).toHaveText('Checked: this visit is now cancelled.');
  await expect(page.getByRole('button', { name: 'Try cancellation again' })).toHaveCount(0);
  expect(sent).toHaveLength(1);
});

test('busy: the same request is sent again with the same key', async ({ page }) => {
  const { sent } = await openVisit(page, {}, (n) => (n === 1 ? error(409, 'CONCURRENT_MODIFICATION') : 'apply'));
  const dialog = await send(page);
  await expect(dialog).toContainText('Another change is in progress. Please try again.');
  await dialog.getByRole('button', { name: 'Keep visit' }).click();
  await send(page);
  await expect(page.locator('.outcome')).toHaveText('The visit is cancelled.');
  expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
});

for (const c of [
  { name: 'already cancelled', now: 'CANCELLED', text: 'This visit is already cancelled. Your request changed nothing.' },
  { name: 'already started', now: 'IN_PROGRESS', text: 'This visit has already started, so it cannot be cancelled. Your request changed nothing.' },
  { name: 'already completed', now: 'COMPLETED', text: 'This visit is now completed, so it cannot be cancelled. Your request changed nothing.' },
] as const) {
  test(`refused: ${c.name}`, async ({ page }) => {
    await openVisit(page, {}, (_, visit) => {
      visit.now = { ...visit.now, status: c.now, allowed_actions: [] };
      return error(409, 'INVALID_STATE_TRANSITION');
    });
    await send(page);
    await expect(page.locator('.outcome')).toHaveText(c.text);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

for (const c of [
  { name: 'your own visit, or no right', answer: error(403, 'FORBIDDEN'), text: 'Your account cannot cancel this visit. Staff cannot cancel, as the clinic, their own visit, one they booked, or one for someone they act for. Your request changed nothing.' },
  { name: 'own visit that has started', answer: error(409, 'INVALID_STATE_TRANSITION', { reason_code: 'patient_cancel_closed' }), text: 'This visit has already started, or the patient is checked in, so you cannot cancel it from your account. Your request changed nothing.' },
  { name: 'not found', answer: error(404, 'NOT_FOUND'), text: 'This visit cannot be cancelled from your account. Your request changed nothing.' },
]) {
  test(`refused: ${c.name}`, async ({ page }) => {
    await openVisit(page, {}, () => c.answer);
    await send(page);
    await expect(page.locator('.outcome')).toHaveText(c.text);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
}

test('a reason the server does not allow this account is said on the field', async ({ page }) => {
  const { sent } = await openVisit(page, {}, (n) => (n === 1 ? error(422, 'VALIDATION_ERROR', { errors: { reason: ['This reason is not available to you.'] } }) : 'apply'));
  const dialog = await send(page, 'The patient asked to cancel');
  await expect(dialog).toContainText('This reason is not available to you.');
  await dialog.getByLabel('Reason').selectOption({ label: 'Other reason' });
  await dialog.getByRole('button', { name: 'Cancel visit' }).click();
  await expect(page.locator('.outcome')).toHaveText('The visit is cancelled.');
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('no-show on a visit that needs a new time: all money paid online is asked back', async ({ page }) => {
  await openVisit(page, { needs_rescheduling: true, allowed_actions: ['no_show'] });
  await page.getByRole('button', { name: 'Mark as no-show' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as no-show?' });
  await expect(dialog).toContainText('The time is released. All money the patient paid online is asked back. This cannot be undone here.');
});

test('the refunds page heading names missed visits', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.goto('/refunds');
  await expect(page.getByText('Refunds for cancellations and missed visits, and money set aside for Finance, are returned only after you approve them. Oldest first.')).toBeVisible({ timeout: 60_000 });
});

test('a visit of the caller’s own: only the patient’s reasons, and the patient’s money sentence', async ({ page }) => {
  const { sent } = await openVisit(page, { cancels_as_patient: true });
  await opener(page).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByLabel('Reason').getByRole('option')).toHaveText(['Choose a reason', 'I have a schedule conflict', 'I no longer need it', 'I booked it by mistake', 'Other reason']);
  await dialog.getByLabel('Reason').selectOption('NO_LONGER_NEEDED');
  await expect(dialog).toContainText(BY_PATIENT);
  await expect(dialog).not.toContainText(ON_REASON);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByRole('button', { name: 'Cancel visit' }).click();
  await expect(page.getByText('The visit is cancelled.')).toBeVisible();
  expect(sent[0].postDataJSON()).toEqual({ reason: 'NO_LONGER_NEEDED' });
});
