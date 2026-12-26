import { expect, test, type Page, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data } from '../tests/contract';

/**
 * Booking fees increment 17, first part: the staff waiver, paid bookings that wait for the clinic, and why a booking expired.
 * Synthetic data only.
 */
const LIST = /\/api\/v1\/appointments(\?.*)?$/;
const AWAITING = /\/api\/v1\/appointments\/awaiting-answer(\?.*)?$/;
const DETAIL = /\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/;
const WAIVER = /\/api\/v1\/appointments\/[^/]+\/fee-waiver$/;
const ANSWER = /\/api\/v1\/appointments\/[^/]+\/(approve|decline)$/;

const body = (status: number, data: object) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
const answer = <T = never,>(data: NoInfer<T>, meta: object = {}) => body(200, { success: true, data, meta, message: null });
const refuse = (status: number, code: string, reason?: string, current?: string, errors: Record<string, string[]> = {}) =>
  body(status, { success: false, message: 'x', code, ...(reason ? { reason_code: reason } : {}), errors: current ? { current_status: [current] } : errors, request_id: null });

type Booking = Data<'/appointments/{id}'>;
const peso = (amount: number) => ({ amount, currency: 'PHP' });
const base: Booking = {
  ...appointment, needs_rescheduling: false, history: [], doctor_service_mode_id: 'mode1', reschedule_proposal: null, allowed_actions: [],
  coverage: null, clinic_payment: null,
};
/** A booking whose reservation fee of ₱100.00 is still to be paid online. */
const unpaid: Partial<Booking> = {
  status: 'PENDING_PAYMENT', allowed_actions: ['cancel', 'waive_fee'], due_at_clinic: peso(40_000), paid_online: peso(0), due_online: peso(10_000),
};
const waived: Partial<Booking> = {
  status: 'CONFIRMED', allowed_actions: ['cancel'], due_at_clinic: peso(50_000), paid_online: undefined, due_online: undefined, reservation_fee_waived_by_clinic: true,
};
const waitingPaid: Partial<Booking> = {
  status: 'PENDING_CONFIRMATION', confirm_by: '2027-01-10T01:00:00Z', allowed_actions: ['cancel', 'approve', 'decline'], due_at_clinic: peso(40_000),
  paid_online: peso(10_000), due_online: peso(0),
};

interface Server {
  booking: Booking;
  reads: number;
  sent: { key: string | undefined; body: unknown }[];
  /** What the next waiver gets; by default it is applied. */
  reply: ((r: Route) => Promise<void>) | null;
}

async function setup(page: Page, over: Partial<Booking> = {}, roles = ['CLINIC_MANAGER']) {
  const server: Server = { booking: { ...base, ...over }, reads: 0, sent: [], reply: null };
  await mockApi(page, { roles });
  await page.route(LIST, (r) => r.fulfill(answer<Booking[]>([server.booking], { next_cursor: null })));
  await page.route(DETAIL, (r) => { server.reads += 1; return r.fulfill(answer<Booking>(server.booking)); });
  await page.route(AWAITING, (r) => {
    const rows = server.booking.status === 'PENDING_CONFIRMATION' ? [server.booking] : [];
    const all = new URL(r.request().url()).searchParams.get('rows') === '0' ? {} : { appointments: rows as Data<'/appointments'> };
    return r.fulfill(answer<Data<'/appointments/awaiting-answer'>>({ count: rows.length, nearest_confirm_by: rows[0]?.confirm_by ?? null, ...all }));
  });
  await page.route(WAIVER, (r) => {
    server.sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    if (server.reply) return server.reply(r);
    server.booking = { ...server.booking, ...waived };
    return r.fulfill(answer<Booking>(server.booking));
  });
  await page.route(ANSWER, (r) => {
    server.booking = { ...server.booking, status: 'CANCELLED', cancellation_reason: 'BOOKING_DECLINED', confirm_by: undefined, allowed_actions: [] };
    return r.fulfill(answer<Booking>(server.booking));
  });
  return server;
}

async function openBooking(page: Page) {
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
}

async function scan(page: Page) {
  await expectNoHorizontalScroll(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished)));
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
}

const card = (page: Page) => page.getByRole('region', { name: 'Waiting for the reservation fee' });
const opener = (page: Page) => card(page).getByRole('button', { name: 'Waive reservation fee' });
const dialog = (page: Page) => page.getByRole('dialog');
const reason = (page: Page) => dialog(page).getByLabel('Reason');
const confirm = (page: Page) => dialog(page).getByRole('button', { name: 'Waive fee' });
const details = (page: Page) => page.getByRole('region', { name: 'Details' });

async function send(page: Page, value = 'GOODWILL') {
  await opener(page).click();
  await reason(page).selectOption(value);
  await confirm(page).click();
}

test('the waiver says what happens, needs a listed reason and is confirmed by keyboard on a 320 px screen', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(card(page)).toContainText('It is not confirmed until the reservation fee is paid online. ₱100.00 is to be paid online.');
  await scan(page);
  await opener(page).focus();
  await page.keyboard.press('Enter');
  const box = dialog(page);
  await expect(box.getByRole('heading', { name: 'Waive the reservation fee?' })).toBeVisible();
  for (const text of [
    'The visit is confirmed now.', 'The patient pays everything, ₱500.00, at the clinic. Nothing is paid online.',
    'If money still arrives from a payment they started, all of it is returned after Finance approves it.', 'This cannot be withdrawn.',
  ]) await expect(box).toContainText(text);
  await expect(reason(page).locator('option')).toHaveText(['Choose a reason', 'Follow-up visit', 'The patient cannot pay online', 'Clinic mistake', 'Goodwill', 'Other']);
  await expect(box.locator('input, textarea')).toHaveCount(0);

  await confirm(page).focus();
  await page.keyboard.press('Enter');
  await expect(box.getByText('Choose a reason.', { exact: true })).toBeVisible();
  await expect(reason(page)).toBeFocused();
  expect(server.sent).toEqual([]);
  await scan(page);

  await reason(page).selectOption('GOODWILL');
  await confirm(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Reservation fee waived. The visit is confirmed.' })).toBeVisible();
  await expect(page.locator('.outcome')).toBeFocused();
  expect(server.sent).toHaveLength(1);
  expect(server.sent[0].body).toEqual({ reason_code: 'GOODWILL' });
  expect(server.sent[0].key).toBeTruthy();
  await expect(card(page)).toHaveCount(0);
  await expect(details(page)).toContainText('Waived by clinic staff. Nothing was to be paid online. Due at the clinic: ₱500.00.');
  await scan(page);
});

test('cancel sends nothing and the keyboard goes back to the button', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  await opener(page).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(opener(page)).toBeFocused();
  expect(server.sent).toEqual([]);
});

test('no waiver is offered unless the server allows it', async ({ page }) => {
  await setup(page, { ...unpaid, allowed_actions: ['cancel'] });
  await openBooking(page);
  await expect(details(page)).toBeVisible();
  await expect(page.getByRole('button', { name: /waive/i })).toHaveCount(0);
});

const CHANGED = 'Your request changed nothing.';
const refusals: { name: string; reply: ReturnType<typeof refuse>; text: string }[] = [
  { name: 'already waived', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'already_waived', 'CONFIRMED'), text: 'The reservation fee of this booking was already waived or reduced.' },
  { name: 'no longer waiting', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'not_awaiting_payment', 'CONFIRMED'), text: 'This booking is no longer waiting for a payment: it is now confirmed.' },
  { name: 'hold ended', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'hold_expired', 'PENDING_PAYMENT'), text: 'The time held for this booking has ended, so the fee can no longer be waived. The patient can book again.' },
  { name: 'started', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'appointment_started', 'PENDING_PAYMENT'), text: 'This visit has already started, so the fee can no longer be waived.' },
  { name: 'nothing to waive', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'nothing_to_waive', 'PENDING_PAYMENT'), text: 'This booking has no reservation fee that can be waived.' },
  { name: 'another state refusal', reply: refuse(409, 'INVALID_STATE_TRANSITION'), text: 'The fee of this booking can no longer be waived.' },
  { name: 'not allowed', reply: refuse(403, 'FORBIDDEN'), text: 'You cannot waive this fee. A manager cannot waive it for their own booking, one they made, or one for someone they act for.' },
  { name: 'gone', reply: refuse(404, 'NOT_FOUND'), text: 'This booking cannot be changed from your account, or waiving is not available now.' },
];
for (const c of refusals) {
  test(`a refused waiver is explained and the booking read again: ${c.name}`, async ({ page }) => {
    const server = await setup(page, unpaid);
    await openBooking(page);
    const reads = server.reads;
    server.reply = (r) => r.fulfill(c.reply);
    await send(page);
    await expect(page.locator('.outcome')).toContainText(`${c.text} ${CHANGED}`);
    await expect(page.locator('.outcome')).toBeFocused();
    await expect(dialog(page)).toBeHidden();
    await expect.poll(() => server.reads).toBeGreaterThan(reads);
  });
}

test('a manager without two-step sign-in is told to set it up', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  server.reply = (r) => r.fulfill(refuse(403, 'MFA_REQUIRED'));
  await send(page);
  await expect(page.locator('.outcome')).toContainText('Set up two-step sign-in before you waive a fee.');
  await expect(page.locator('.outcome').getByRole('link', { name: 'Set up two-step sign-in' })).toBeVisible();
});

test('a refused reason is said at its field', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  server.reply = (r) => r.fulfill(refuse(422, 'VALIDATION_FAILED', undefined, undefined, { reason_code: ['The selected reason code is invalid.'] }));
  await send(page);
  await expect(dialog(page).getByText('The selected reason code is invalid.')).toBeVisible();
  await expect(reason(page)).toBeFocused();
});

test('a change in progress is retried with the same key', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  server.reply = (r) => r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION'));
  await send(page);
  await expect(dialog(page).getByRole('alert')).toContainText('Another change is in progress. Please try again.');
  server.reply = null;
  await confirm(page).click();
  await expect(page.locator('.outcome')).toContainText('Reservation fee waived.');
  expect(server.sent).toHaveLength(2);
  expect(server.sent[1].key).toBe(server.sent[0].key);
});

test('no answer: the booking is read again before the waiver can be sent again, with the same key and reason', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  const reads = server.reads;
  server.reply = (r) => r.abort();
  await send(page, 'CLINIC_ERROR');
  await expect(page.locator('.outcome')).toContainText('We got no answer from the server. Check the booking below before doing anything else.');
  await expect.poll(() => server.reads).toBeGreaterThan(reads);
  await expect(opener(page)).toHaveCount(0);
  server.reply = null;
  await page.getByRole('button', { name: 'Try waiver again' }).click();
  await expect(reason(page)).toBeDisabled();
  await expect(reason(page)).toHaveValue('CLINIC_ERROR');
  await dialog(page).getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.outcome')).toContainText('Reservation fee waived.');
  expect(server.sent).toHaveLength(2);
  expect(server.sent[1]).toEqual(server.sent[0]);
});

for (const c of [
  { name: 'it was saved', after: waived, text: 'Checked: the reservation fee of this booking is waived.' },
  { name: 'the booking moved on without it', after: { status: 'EXPIRED' as const, allowed_actions: [] }, text: 'Checked: the fee was not waived. This booking is now expired.' },
]) {
  test(`no answer to a waiver, and the read settles it: ${c.name}`, async ({ page }) => {
    const server = await setup(page, unpaid);
    await openBooking(page);
    server.reply = (r) => { server.booking = { ...server.booking, ...c.after }; return r.abort(); };
    await send(page);
    await expect(page.locator('.outcome')).toContainText(c.text);
    await expect(page.getByRole('button', { name: 'Try waiver again' })).toHaveCount(0);
    expect(server.sent).toHaveLength(1);
  });
}

test('a waived booking that will not take place says only that it was waived', async ({ page }) => {
  await setup(page, { ...waived, status: 'CANCELLED', due_at_clinic: peso(0) });
  await openBooking(page);
  await expect(details(page)).toContainText('Waived by clinic staff. Nothing was to be paid online.');
  await expect(details(page)).not.toContainText('Due at the clinic');
});

const RETURNS = 'If it is declined or nobody answers in time, all of it is returned automatically.';
for (const c of [
  { name: 'who sees online amounts', paid: peso(10_000), text: 'The patient has paid ₱100.00 online.', roles: ['CLINIC_MANAGER'] },
  { name: 'who does not', paid: null, text: 'The patient paid online. Your account does not show the amount.', roles: ['CLINIC_STAFF'] },
]) {
  test(`a paid booking that waits says so to a person ${c.name}: list, visit and decline`, async ({ page }) => {
    await setup(page, { ...waitingPaid, paid_online: c.paid, due_online: c.paid === null ? null : peso(0) }, c.roles);
    await page.goto('/appointments');
    const list = page.getByRole('region', { name: /^Waiting for your answer/ });
    await expect(list).toContainText(`${c.text} ${RETURNS}`, { timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText(c.text);
    if (c.paid === null) await expect(page.locator('main')).not.toContainText(/₱\d/);
    await page.setViewportSize({ width: 320, height: 640 });
    await scan(page);
    await openBooking(page);
    const waiting = page.getByRole('region', { name: 'Waiting for your answer' });
    await expect(waiting).toContainText(`${c.text} ${RETURNS}`);
    await scan(page);
    await waiting.getByRole('button', { name: 'Decline' }).click();
    await expect(dialog(page)).toContainText('Everything they paid online is returned to them automatically.');
    await dialog(page).getByRole('button', { name: 'Decline booking' }).click();
    await expect(page.locator('.outcome')).toContainText('Booking declined. The time is released. What was paid online is returned automatically.');
  });
}

test('a booking with nothing paid online says nothing about a payment', async ({ page }) => {
  await setup(page, { ...waitingPaid, paid_online: undefined, due_online: undefined, due_at_clinic: peso(50_000) });
  await openBooking(page);
  const waiting = page.getByRole('region', { name: 'Waiting for your answer' });
  await expect(waiting).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/paid/i);
  await waiting.getByRole('button', { name: 'Decline' }).click();
  await expect(dialog(page)).not.toContainText(/online/);
});

for (const c of [
  { reason: 'CLINIC_DID_NOT_ANSWER' as const, text: 'Nobody answered in time. Anything paid online is returned in full.' },
  { reason: 'PAYMENT_TOO_LATE_FOR_CLINIC' as const, text: 'The payment came too late for the clinic to answer. Anything paid online is returned in full.' },
]) {
  test(`an expired booking says why in the list and on the visit: ${c.reason}`, async ({ page }) => {
    await setup(page, { status: 'EXPIRED', expiry_reason: c.reason });
    await page.goto('/appointments');
    await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText(c.text, { timeout: 60_000 });
    await openBooking(page);
    await expect(details(page)).toContainText(c.text);
    await page.setViewportSize({ width: 320, height: 640 });
    await scan(page);
  });
}

/** The waiver is saved and the patient cancels before the booking is read again (check-fees27 C-1). */
test('waived and cancelled at the same moment: the notice says what the booking is now', async ({ page }) => {
  const server = await setup(page, unpaid);
  await openBooking(page);
  server.reply = (r) => {
    const done = { ...server.booking, ...waived };
    server.booking = { ...done, status: 'CANCELLED', allowed_actions: [], due_at_clinic: peso(0) };
    return r.fulfill(answer<Booking>(done));
  };
  await send(page);
  await expect(page.locator('.outcome')).toHaveText('Reservation fee waived. The booking is now cancelled.');
  await expect(page.locator('main')).not.toContainText('The visit is confirmed');
});
