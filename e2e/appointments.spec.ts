import { expect, test, type Page, type Request } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data } from '../tests/contract';

const PROPOSE_URL = /\/appointments\/[^/]+\/reschedule-proposals$/;
const LIST_URL = /\/api\/v1\/appointments(\?.*)?$/;

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/** A made-up success, with its type: `ok<Data<'/path'>>(...)`. */
const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => json(200, { success: true, data, meta, message: null });
type Detail = Data<'/appointments/{id}'>;
const booked: Detail = { ...appointment, history: [], doctor_service_mode_id: 'mode1', reschedule_proposal: null, allowed_actions: [], coverage: null, clinic_payment: null };
const error = (status: number, code: string, message = 'x') => json(status, { success: false, message, errors: {}, code, request_id: null });

async function openDetail(page: Page) {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
}

function writes(page: Page): Request[] {
  const sent: Request[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/appointments/')) sent.push(r); });
  return sent;
}

async function review(page: Page) {
  await page.getByRole('radio', { name: /10:00/ }).check();
  await page.getByRole('button', { name: 'Review proposal' }).click();
  return page.getByRole('dialog', { name: 'Propose this time?' });
}

test('list: filters go to the API, nothing goes into the page URL or storage', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  const queries: URLSearchParams[] = [];
  // The console also asks which bookings wait for approval, with no day filter; those are not the list's.
  page.on('request', (r) => { if (LIST_URL.test(r.url())) queries.push(new URL(r.url()).searchParams); });
  await page.goto('/appointments');
  const table = page.getByRole('region', { name: 'Appointments table' });
  await expect(table).toContainText('Testa Patient', { timeout: 60_000 });
  await expect(table).toContainText('Needs a new time');
  expect(queries[0].get('as')).toBe('clinic');
  expect(queries[0].get('clinic_id')).toBe(appointment.location.clinic_id);
  expect(queries[0].get('from')).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00\+08:00$/);

  await page.getByLabel('Location').selectOption({ label: 'Makati branch' });
  await page.getByLabel('Status').selectOption('CONFIRMED');
  await page.getByLabel('From date').fill('2027-01-11');
  await page.getByLabel('To date').fill('2027-01-11');
  await expect.poll(() => queries.at(-1)?.get('to')).toBe('2027-01-12T00:00:00+08:00');
  expect(queries.at(-1)!.get('clinic_location_id')).toBe(appointment.location.id);
  expect(queries.at(-1)!.get('status')).toBe('CONFIRMED');

  await page.getByLabel('To date').fill('2027-01-01');
  await expect(page.getByText('on or after the From date')).toBeVisible();
  expect(new URL(page.url()).search).toBe('');
  await page.getByLabel('To date').fill('');

  await table.getByRole('link').first().click();
  await expect(page).toHaveURL(new RegExp(`/appointments/${APPOINTMENT_ID}$`));
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('Testa');
  await page.getByRole('link', { name: 'Back to appointments' }).click();
  await expect(page.getByLabel('From date')).toHaveValue('2027-01-11');
});

test('list: paging, empty and error states', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  let mode: 'fail' | 'empty' | 'paged' = 'fail';
  await page.route(LIST_URL, (r) => {
    if (mode === 'fail') return r.fulfill(error(500, 'SERVER_ERROR'));
    const cursor = new URL(r.request().url()).searchParams.get('cursor');
    const rows = mode === 'empty' ? [] : [{ ...appointment, patient: { id: 'p', first_name: cursor ? 'Second' : 'First', last_name: 'Page' } }];
    return r.fulfill(ok<Data<'/appointments'>>(rows, { next_cursor: mode === 'paged' && !cursor ? 'next1' : null }));
  });
  await page.goto('/appointments');
  await expect(page.getByText('Something went wrong on our side')).toBeVisible({ timeout: 60_000 });
  mode = 'empty';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No appointments match these filters.')).toBeVisible();
  mode = 'paged';
  await page.getByRole('button', { name: 'Refresh' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Second Page')).toBeVisible();
  await page.getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByText('First Page')).toBeVisible();
});

test('propose then withdraw; only same-mode times', async ({ page }) => {
  await openDetail(page);
  const sent = writes(page);
  await expect(page.getByRole('radio')).toHaveCount(2);
  const dialog = await review(page);
  await expect(dialog).toContainText('Nothing moves unless the patient or guardian accepts');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();

  await expect(page.getByText('Proposal sent.')).toBeVisible();
  const card = page.getByRole('region', { name: 'Proposed new time' });
  await expect(card).toContainText('Waiting for the patient');
  await expect(page.getByRole('button', { name: 'Review proposal' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Withdraw proposal' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw proposal' }).click();
  await expect(page.getByText('Proposal withdrawn.')).toBeVisible();
  await expect(card).toHaveCount(0);

  expect(sent).toHaveLength(2);
  expect(sent[0].postDataJSON()).toEqual({ slot_id: '01a1ef01-0000-7000-8000-000000005001' });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1].url()).toMatch(/\/withdraw$/);
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('unknown outcome: the retry repeats the same key and body, even after closing the dialog', async ({ page }) => {
  await openDetail(page);
  const sent = writes(page);
  let calls = 0;
  await page.route(PROPOSE_URL, (r) => (++calls === 1 ? r.abort('connectionreset') : r.fallback()));
  let dialog = await review(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  await expect(page.getByRole('button', { name: 'Review proposal' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Try proposal again' }).click();
  dialog = page.getByRole('dialog', { name: 'Propose this time?' });
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Proposal sent.')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
  expect(sent[1].postData()).toBe(sent[0].postData());
});

test('retry after a server error that is refused says the earlier request may have done it', async ({ page }) => {
  await openDetail(page);
  let calls = 0;
  await page.route(PROPOSE_URL, (r) => r.fulfill(++calls === 1 ? error(500, 'SERVER_ERROR') : error(409, 'INVALID_STATE_TRANSITION', 'A new time is already waiting for the patient.')));
  const dialog = await review(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Your earlier request may be what changed this')).toBeVisible();
  await expect(page.getByText('changed nothing')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

for (const c of [
  { name: 'time taken', response: error(409, 'SLOT_UNAVAILABLE', 'This time is no longer available. Please choose another.'), text: 'Your request changed nothing: This time is no longer available' },
  { name: 'changed fee', response: error(409, 'INVALID_STATE_TRANSITION', 'The fee for this service has changed, so the appointment cannot be moved.'), text: 'The fee for this service has changed' },
  { name: 'forbidden', response: error(403, 'FORBIDDEN'), text: 'You are not allowed to do this for this appointment' },
  { name: 'access changed', response: error(403, 'IDEMPOTENCY_AUTHORITY_CHANGED'), text: 'may have gone through' },
]) {
  test(`${c.name} closes the dialog and explains`, async ({ page }) => {
    await openDetail(page);
    await page.route(PROPOSE_URL, (r) => r.fulfill(c.response));
    await (await review(page)).getByRole('button', { name: 'Send proposal' }).click();
    await expect(page.getByText(c.text)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('a busy time keeps the dialog; the next try is a new request', async ({ page }) => {
  await openDetail(page);
  const sent = writes(page);
  let calls = 0;
  await page.route(PROPOSE_URL, (r) => (++calls === 1 ? r.fulfill(error(409, 'CONCURRENT_MODIFICATION')) : r.fallback()));
  const dialog = await review(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await expect(dialog).toContainText('Another change is in progress');
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await expect(page.getByText('Proposal sent.')).toBeVisible();
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('no open times, and an appointment outside your clinic', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(/\/availability(\?.*)?$/, (r) => r.fulfill(ok<Data<'/doctors/{doctorId}/availability'>>([])));
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByText('No open times for this service')).toBeVisible({ timeout: 60_000 });
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => r.fulfill(error(404, 'NOT_FOUND', 'Appointment not found.')));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Appointment not found.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review proposal' })).toHaveCount(0);
});

test('Appointments is in the navigation only for clinic roles', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  await page.goto('/audit-logs');
  await expect(page.getByRole('link', { name: 'Audit logs' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Appointments' })).toHaveCount(0);
});

test('an unanswered proposal is settled once a read shows it', async ({ page }) => {
  await openDetail(page);
  await page.route(PROPOSE_URL, (r) => r.abort('connectionreset'));
  const dialog = await review(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await expect(dialog).toContainText('We do not know');
  const reschedule_proposal: Detail['reschedule_proposal'] = { id: 'p1', proposed_by: 'CLINIC', starts_at: '2027-01-12T02:00:00Z', ends_at: '2027-01-12T02:20:00Z', expires_at: '2027-01-10T01:00:00Z', free_cancel_until_if_accepted: null };
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => r.fulfill(ok<Detail>({ ...booked, reschedule_proposal, allowed_actions: ['withdraw_reschedule'] })));
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  await expect(page.getByText('Checked: a proposal for that time')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try proposal again' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Withdraw proposal' })).toBeVisible();
});

test('an unanswered withdrawal is settled once a read shows the proposal gone', async ({ page }) => {
  let current: Detail['reschedule_proposal'] = {
    id: 'p1', proposed_by: 'CLINIC', starts_at: '2027-01-12T02:00:00Z', ends_at: '2027-01-12T02:20:00Z', expires_at: '2027-01-10T01:00:00Z', free_cancel_until_if_accepted: null,
  };
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => r.fulfill(ok<Detail>({
    ...booked, reschedule_proposal: current,
    allowed_actions: [current ? 'withdraw_reschedule' : 'propose_reschedule'],
  })));
  // The withdrawal is applied on the server, but the answer never arrives.
  await page.route(/\/reschedule-proposals\/[^/]+\/withdraw$/, (r) => { current = null; return r.abort('connectionreset'); });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });

  await page.getByRole('button', { name: 'Withdraw proposal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Withdraw this proposal?' });
  await dialog.getByRole('button', { name: 'Withdraw proposal' }).click();
  await expect(dialog).toContainText('We do not know');
  await dialog.getByRole('button', { name: 'Close and check' }).click();

  await expect(page.getByText('Checked: that proposal is no longer open')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try withdrawal again' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Proposed new time' })).toHaveCount(0);
});

test('a first try refused as not found says the request changed nothing', async ({ page }) => {
  await openDetail(page);
  await page.route(PROPOSE_URL, (r) => r.fulfill(error(404, 'NOT_FOUND', 'Appointment not found.')));
  await (await review(page)).getByRole('button', { name: 'Send proposal' }).click();
  await expect(page.getByText('Your request changed nothing: Appointment not found.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try proposal again' })).toHaveCount(0);
});

test('a location filter with no rows says you only see the locations you are assigned to', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(LIST_URL, (r) => {
    const atLocation = new URL(r.request().url()).searchParams.has('clinic_location_id');
    return r.fulfill(ok<Data<'/appointments'>>(atLocation ? [] : [appointment], { next_cursor: null }));
  });
  await page.goto('/appointments');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient', { timeout: 60_000 });
  await page.getByLabel('Location').selectOption({ label: 'Makati branch' });
  await expect(page.getByText('You only see appointments at the locations you are assigned to.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Appointments table' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
});

for (const c of [
  { name: 'rate limited', response: error(429, 'RATE_LIMITED', 'Too many attempts.'), text: 'Too many attempts. Please wait a few minutes' },
  { name: 'session expired', response: error(419, 'SESSION_EXPIRED', 'Your session has expired.'), text: 'Your session has expired.' },
]) {
  test(`a retry answered ${c.name} keeps the unanswered key and body`, async ({ page }) => {
    await openDetail(page);
    const sent = writes(page);
    let calls = 0;
    await page.route(PROPOSE_URL, (r) => {
      calls += 1;
      if (calls === 1) return r.abort('connectionreset');
      if (calls === 2) return r.fulfill(c.response);
      return r.fallback();
    });
    let dialog = await review(page);
    await dialog.getByRole('button', { name: 'Send proposal' }).click();
    await expect(dialog).toContainText('We do not know');
    await dialog.getByRole('button', { name: 'Close and check' }).click();
    await page.getByRole('button', { name: 'Try proposal again' }).click();
    dialog = page.getByRole('dialog', { name: 'Propose this time?' });
    await dialog.getByRole('button', { name: 'Try again' }).click();

    await expect(dialog).toContainText(c.text);
    await expect(dialog).toContainText('We do not know');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText('Proposal sent.')).toBeVisible();

    expect(sent).toHaveLength(3);
    expect(new Set(sent.map((r) => r.headers()['idempotency-key'])).size).toBe(1);
    expect(new Set(sent.map((r) => r.postData())).size).toBe(1);
    await expect(page.getByText('changed nothing')).toHaveCount(0);
  });
}

const NO_SHOW_MONEY = 'If the terms the patient accepted return money for a missed visit, a refund request goes to MediConnect Finance.';
const DESK_URL = /\/appointments\/[^/]+\/(check-in|no-show)$/;
const DETAIL_URL = /\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/;
const detailWith = (status: Detail['status'], allowed_actions: Detail['allowed_actions']) => ok<Detail>({ ...booked, status, allowed_actions });

test('check in, then no-show after confirming', async ({ page }) => {
  await openDetail(page);
  const sent = writes(page);
  await page.getByRole('button', { name: 'Check in' }).click();
  await page.getByRole('dialog', { name: 'Check in this patient?' }).getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText('Patient checked in.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Check in' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Mark as no-show' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as no-show?' });
  await expect(dialog).toContainText('Testa Patient was checked in');
  await expect(dialog).toContainText('left before being seen');
  await expect(dialog).not.toContainText('did not attend');
  // The fixture visit needs a new time because of the clinic.
  await expect(dialog).toContainText('The time is released. All money the patient paid online is asked back. This cannot be undone here.');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toHaveLength(1);

  await page.getByRole('button', { name: 'Mark as no-show' }).click();
  await dialog.getByRole('button', { name: 'Mark as no-show' }).click();
  await expect(page.getByText('Marked as no-show.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark as no-show' })).toHaveCount(0);
  expect(sent.map((r) => r.url().split('/').pop())).toEqual(['check-in', 'no-show']);
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
});

test('the no-show question of a patient who never checked in says the same about money', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(DETAIL_URL, (r) => r.fulfill(ok<Detail>({ ...booked, status: 'CONFIRMED', needs_rescheduling: false, allowed_actions: ['no_show'] })));
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await page.getByRole('button', { name: 'Mark as no-show' }).click({ timeout: 60_000 });
  const dialog = page.getByRole('dialog', { name: 'Mark as no-show?' });
  await expect(dialog).toContainText('did not attend');
  await expect(dialog).toContainText(`The time is released. ${NO_SHOW_MONEY} This cannot be undone here.`);
  expect(await axeViolations(page)).toEqual([]);
  await page.setViewportSize({ width: 320, height: 720 });
  await expectNoHorizontalScroll(page);
});

test('no front desk buttons unless the API offers them', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(DETAIL_URL, (r) => r.fulfill(detailWith('CONFIRMED', ['cancel'])));
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /check in|no-show/i })).toHaveCount(0);
});

for (const c of [
  { action: 'Check in', title: 'Check in this patient?', done: 'Patient checked in.', refusal: 'Check-in opens on the day of the appointment.' },
  { action: 'Mark as no-show', title: 'Mark as no-show?', done: 'Marked as no-show.', refusal: 'A no-show can be recorded 15 minutes after the start time.' },
]) {
  const send = async (page: Page) => {
    await page.getByRole('button', { name: c.action }).click();
    const dialog = page.getByRole('dialog', { name: c.title });
    await dialog.getByRole('button', { name: c.action }).click();
    return dialog;
  };

  test(`${c.action}: a refusal is explained and the next try is a new request`, async ({ page }) => {
    await openDetail(page);
    const sent = writes(page);
    let calls = 0;
    await page.route(DESK_URL, (r) => (++calls === 1 ? r.fulfill(error(409, 'INVALID_STATE_TRANSITION', c.refusal)) : r.fallback()));
    await send(page);
    await expect(page.getByText(`Your request changed nothing: ${c.refusal}`)).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await send(page);
    await expect(page.getByText(c.done)).toBeVisible();
    expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
  });

  test(`${c.action}: a busy answer keeps the dialog and uses a new key`, async ({ page }) => {
    await openDetail(page);
    const sent = writes(page);
    let calls = 0;
    await page.route(DESK_URL, (r) => (++calls === 1 ? r.fulfill(error(409, 'CONCURRENT_MODIFICATION')) : r.fallback()));
    const dialog = await send(page);
    await expect(dialog).toContainText('Another change is in progress');
    await dialog.getByRole('button', { name: c.action }).click();
    await expect(page.getByText(c.done)).toBeVisible();
    expect(sent[1].headers()['idempotency-key']).not.toBe(sent[0].headers()['idempotency-key']);
  });

  test(`${c.action}: unknown outcome keeps the key and hides other actions`, async ({ page }) => {
    await openDetail(page);
    const sent = writes(page);
    let calls = 0;
    await page.route(DESK_URL, (r) => (++calls === 1 ? r.abort('connectionreset') : r.fallback()));
    let dialog = await send(page);
    await expect(dialog).toContainText('We do not know');
    await dialog.getByRole('button', { name: 'Close and check' }).click();
    await expect(page.getByRole('button', { name: /^(Check in|Mark as no-show|Review proposal)$/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^Try (check-in|no-show) again$/ }).click();
    dialog = page.getByRole('dialog', { name: c.title });
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByText(c.done)).toBeVisible();
    expect(sent).toHaveLength(2);
    expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
  });
}

for (const c of [
  { action: 'Check in', status: 'CHECKED_IN' as const, text: 'Checked: this patient is now checked in.' },
  { action: 'Mark as no-show', status: 'NO_SHOW' as const, text: 'Checked: this appointment is now marked as no-show.' },
]) {
  test(`${c.action}: an unanswered request is settled once a read shows it`, async ({ page }) => {
    await openDetail(page);
    await page.route(DESK_URL, (r) => r.abort('connectionreset'));
    await page.getByRole('button', { name: c.action }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: c.action }).click();
    await expect(dialog).toContainText('We do not know');
    await page.route(DETAIL_URL, (r) => r.fulfill(detailWith(c.status, [])));
    await dialog.getByRole('button', { name: 'Close and check' }).click();
    await expect(page.getByText(c.text)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Try .* again$/ })).toHaveCount(0);
  });
}

const COMPLETE_URL = /\/api\/v1\/appointments\/[^/]+\/complete$/;

/** A checked-in visit the API lets this user complete; the mock answers each completion with `answer`. */
async function openCompletable(page: Page, answer: (calls: number) => { status: number; contentType: string; body: string } | 'apply') {
  let status: Detail['status'] = 'CHECKED_IN';
  let calls = 0;
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.route(DETAIL_URL, (r) => r.fulfill(detailWith(status, status === 'CHECKED_IN' ? ['no_show', 'complete'] : [])));
  await page.route(COMPLETE_URL, (r) => {
    const a = answer(++calls);
    if (a !== 'apply') return r.fulfill(a);
    status = 'COMPLETED';
    return r.fulfill(ok<Data<'/appointments/{id}/complete', 'post'>>({ ...booked, status }));
  });
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
  return { setStatus: (s: Detail['status']) => { status = s; } };
}

async function sendComplete(page: Page) {
  await page.getByRole('button', { name: 'Mark visit completed' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark this visit completed?' });
  await dialog.getByRole('button', { name: 'Mark visit completed' }).click();
  return dialog;
}

test('complete: hidden unless the API offers it', async ({ page }) => {
  await openDetail(page);
  await expect(page.getByRole('button', { name: 'Check in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark visit completed' })).toHaveCount(0);
});

test('complete: confirm, send the shown status once, then the button is gone', async ({ page }) => {
  await openCompletable(page, () => 'apply');
  const sent = writes(page);
  await page.getByRole('button', { name: 'Mark visit completed' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark this visit completed?' });
  await expect(dialog).toContainText('This cannot be undone.');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toHaveLength(0);

  await page.getByRole('button', { name: 'Mark visit completed' }).click();
  await dialog.getByRole('button', { name: 'Mark visit completed' }).dblclick();
  await expect(page.getByText('Visit marked completed.')).toBeVisible();
  await expect(page.locator('.badges')).toContainText('Completed');
  await expect(page.getByRole('button', { name: 'Mark visit completed' })).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ expected_status: 'CHECKED_IN' });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('complete: a 409 says what the visit is now and reloads it', async ({ page }) => {
  const visit = await openCompletable(page, () => ({ ...error(409, 'INVALID_STATE_TRANSITION'), body: JSON.stringify({ success: false, message: 'x', code: 'INVALID_STATE_TRANSITION', errors: { current_status: ['NO_SHOW'] }, request_id: null }) }));
  visit.setStatus('NO_SHOW'); // what the server holds now; the page still shows Checked in until it reads again
  await sendComplete(page);
  await expect(page.getByText('This visit is now no-show.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.badges')).toContainText('No-show');
  await expect(page.getByRole('button', { name: 'Mark visit completed' })).toHaveCount(0);
});

test('complete: a 403 says nothing changed', async ({ page }) => {
  await openCompletable(page, () => error(403, 'FORBIDDEN'));
  await sendComplete(page);
  await expect(page.getByText('You are not allowed to do this for this appointment. Nothing was changed.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('complete: unknown outcome retries with the same key', async ({ page }) => {
  const sent = writes(page);
  await openCompletable(page, (n) => (n === 1 ? error(503, 'SERVER_ERROR') : 'apply'));
  const dialog = await sendComplete(page);
  await expect(dialog).toContainText('We do not know');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Visit marked completed.')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[1].headers()['idempotency-key']).toBe(sent[0].headers()['idempotency-key']);
  expect(sent[1].postData()).toBe(sent[0].postData());
});

test('complete: an online visit is completed by ending its consultation', async ({ page }) => {
  await openCompletable(page, () => ({ ...error(409, 'INVALID_STATE_TRANSITION'), body: JSON.stringify({ success: false, message: 'x', code: 'INVALID_STATE_TRANSITION', reason_code: 'end_consultation', errors: { current_status: ['IN_PROGRESS'] }, request_id: null }) }));
  await sendComplete(page);
  await expect(page.getByText('when the doctor ends the consultation')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('no-show refused for an online visit is explained in plain words and the appointment is read again', async ({ page }) => {
  await openDetail(page);
  let reads = 0;
  page.on('request', (r) => { if (r.method() === 'GET' && DETAIL_URL.test(r.url())) reads += 1; });
  await page.route(DESK_URL, (r) => r.fulfill(json(409, { success: false, message: 'x', errors: {}, code: 'INVALID_STATE_TRANSITION', reason_code: 'join_not_proven', request_id: null })));
  await page.getByRole('button', { name: 'Mark as no-show' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as no-show' }).click();
  await expect(page.getByText('A no-show cannot be recorded for an online visit yet')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => reads).toBeGreaterThan(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('after a 500 only "we do not know" is said', async ({ page }) => {
  await openDetail(page);
  await page.route(PROPOSE_URL, (r) => r.fulfill(error(500, 'SERVER_ERROR')));
  const dialog = await review(page);
  await dialog.getByRole('button', { name: 'Send proposal' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  await expect(dialog).not.toContainText('Something went wrong on our side');
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

const waiting = { id: '01a1ef01-0000-7000-8000-0000000000e1', starts_at: '2027-01-12T02:00:00Z', proposed_by: 'CLINIC', expires_at: '2027-01-10T02:00:00Z' } as NonNullable<Detail['reschedule_proposal']>;

/** A proposal or withdrawal is saved and the booking is cancelled before it is read again (check-fees27 C-1). */
for (const c of [
  { name: 'proposal sent', before: { ...booked, allowed_actions: ['propose_reschedule'] } as Detail, url: PROPOSE_URL, text: 'Proposal sent. The booking is now cancelled.' },
  { name: 'proposal withdrawn', before: { ...booked, allowed_actions: ['withdraw_reschedule'], reschedule_proposal: waiting } as Detail, url: /\/reschedule-proposals\/[^/]+\/withdraw$/, text: 'Proposal withdrawn. The booking is now cancelled.' },
]) {
  test(`cancelled at the same moment: ${c.name}, and the notice says what the booking is now`, async ({ page }) => {
    await mockApi(page, { roles: ['CLINIC_STAFF'] });
    let current = c.before;
    await page.route(/\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/, (r) => r.fulfill(ok<Detail>(current)));
    await page.route(c.url, (r) => {
      current = { ...booked, status: 'CANCELLED' };
      return r.fulfill(ok<Detail>(c.before));
    });
    await page.goto(`/appointments/${APPOINTMENT_ID}`);
    if (c.before.reschedule_proposal) {
      await page.getByRole('button', { name: 'Withdraw proposal' }).click({ timeout: 60_000 });
      await page.getByRole('dialog').getByRole('button', { name: 'Withdraw proposal' }).click();
    } else {
      await page.getByRole('radio', { name: /10:00/ }).check({ timeout: 60_000 });
      await page.getByRole('button', { name: 'Review proposal' }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Send proposal' }).click();
    }
    await expect(page.locator('.outcome')).toHaveText(c.text);
    await expect(page.locator('main')).not.toContainText(/has not moved|stays at its current time/);
  });
}
