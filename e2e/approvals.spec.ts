import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

/** Clinic approval (booking fees increment 6): what waits, until when, and the answer. Synthetic data only. */
const LIST = /\/api\/v1\/appointments(\?.*)?$/;
const DETAIL = /\/api\/v1\/appointments\/[^/]+$/;
const ANSWER = /\/api\/v1\/appointments\/[^/]+\/(approve|decline)$/;

const body = (status: number, data: object) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
const answer = (data: unknown, meta: object = {}) => body(200, { success: true, data, meta, message: null });
const refuse = (status: number, code: string, reason?: string, current?: string) =>
  body(status, { success: false, message: 'x', code, ...(reason ? { reason_code: reason } : {}), errors: current ? { current_status: [current] } : {}, request_id: null });

/** As the API answers: with its own time, which a browser on another origin may read (config/cors.php). */
const dated = (response: ReturnType<typeof body>) => ({ ...response, headers: { date: new Date().toUTCString(), 'access-control-expose-headers': 'Date' } });

const clinics = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: i === 0 ? appointment.location.clinic_id : `01a1ec01-0000-7000-8000-0000000cc0${String(i).padStart(2, '0')}`, name: `Clinic ${i + 1}`, slug: `clinic-${i + 1}`,
}));

/** The person works at these clinics; `counted` gets the address of each question about what waits in one of them. */
async function withClinics(page: Page, n: number) {
  const counted: string[] = [];
  await page.route('**/api/v1/me/clinics', (r) => r.fulfill(answer(clinics(n))));
  page.on('request', (r) => {
    const query = new URL(r.url()).searchParams;
    if (LIST.test(r.url()) && query.get('status') === 'PENDING_CONFIRMATION' && !query.has('from')) counted.push(query.get('clinic_id')!);
  });
  return counted;
}

const goTo = async (page: Page, link: string, heading: string) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${link}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 60_000 });
};

/** 5 hours 20 minutes from now, and a little more so the minutes do not tick over while the page loads. */
const later = (ms = (5 * 60 + 20) * 60_000 + 55_000) => new Date(Date.now() + ms).toISOString();

interface Server {
  booking: Record<string, unknown> & { status: string };
  reads: number;
  sent: { url: string; key: string | undefined }[];
  /** What the next answer does; by default it is applied. */
  reply: ((r: Route) => Promise<void>) | null;
  more: boolean;
}

async function setup(page: Page, over: Record<string, unknown> = {}, roles = ['CLINIC_STAFF']) {
  const server: Server = {
    booking: {
      ...appointment, status: 'PENDING_CONFIRMATION', confirm_by: later(), needs_rescheduling: false, history: [], doctor_service_mode_id: 'mode1',
      reschedule_proposal: null, allowed_actions: ['cancel', 'approve', 'decline'], ...over,
    },
    reads: 0, sent: [], reply: null, more: false,
  };
  await mockApi(page, { roles });
  await page.route(LIST, (r) => {
    const wanted = new URL(r.request().url()).searchParams.get('status');
    const rows = !wanted || wanted === server.booking.status ? [server.booking] : [];
    return r.fulfill(answer(rows, { next_cursor: server.more && wanted === 'PENDING_CONFIRMATION' ? 'next' : null }));
  });
  await page.route(DETAIL, (r) => { server.reads += 1; return r.fulfill(answer(server.booking)); });
  await page.route(ANSWER, (r) => {
    server.sent.push({ url: r.request().url(), key: r.request().headers()['idempotency-key'] });
    if (server.reply) return server.reply(r);
    apply(server, r.request());
    return r.fulfill(answer(server.booking));
  });
  return server;
}

function apply(server: Server, request: Request) {
  const approved = request.url().endsWith('/approve');
  server.booking = {
    ...server.booking, status: approved ? 'CONFIRMED' : 'CANCELLED', confirm_by: undefined, allowed_actions: [],
    cancellation_reason: approved ? null : 'BOOKING_DECLINED',
  };
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: /^Appointments/ });
const card = (page: Page) => page.getByRole('region', { name: 'Waiting for your answer' });
const approveButton = (page: Page) => card(page).getByRole('button', { name: 'Approve' });
const declineButton = (page: Page) => card(page).getByRole('button', { name: 'Decline' });

async function openBooking(page: Page) {
  await page.goto(`/appointments/${APPOINTMENT_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Appointment MC-TEST01' })).toBeVisible({ timeout: 60_000 });
}

async function scan(page: Page) {
  await expectNoHorizontalScroll(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    // Buttons fade their background when the scheme changes; a colour measured halfway belongs to neither scheme.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished)));
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
}

test('the count is in the navigation on any page, and Appointments lists what waits and until when', async ({ page }) => {
  const server = await setup(page, { confirm_by: later(), needs_rescheduling: true });
  const queries: URLSearchParams[] = [];
  page.on('request', (r) => { if (LIST.test(r.url())) queries.push(new URL(r.url()).searchParams); });
  await page.goto('/notifications');
  await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
  expect(Object.fromEntries(queries[0])).toEqual({ as: 'clinic', clinic_id: appointment.location.clinic_id, status: 'PENDING_CONFIRMATION' });

  await nav(page).click();
  const waiting = page.getByRole('region', { name: 'Waiting for your answer (1)' });
  await expect(waiting).toContainText('Testa Patient');
  await expect(waiting).toContainText(/Answer by .+\(Asia\/Manila\), 5 hours 20 minutes left/);
  await expect(waiting).toContainText('Needs a new time');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Answer by');
  await scan(page);

  server.more = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(nav(page)).toHaveText('Appointments (1+ to answer)');
  await expect(page.getByRole('region', { name: 'Waiting for your answer (1+)' })).toContainText('There are more. Choose “Waiting for confirmation” under Status, with all your locations and no To date.');

  await page.getByRole('link', { name: 'Review and answer booking MC-TEST01' }).click();
  await expect(approveButton(page)).toBeVisible();
  expect(page.url()).toMatch(new RegExp(`/appointments/${APPOINTMENT_ID}$`));
});

test('with nothing waiting the console looks as before', async ({ page }) => {
  await setup(page, { status: 'CONFIRMED', confirm_by: undefined, allowed_actions: ['check_in'] });
  await page.goto('/appointments');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient', { timeout: 60_000 });
  await expect(nav(page)).toHaveText('Appointments');
  await expect(page.getByText(/waiting for your answer|Answer by/i)).toHaveCount(0);
  await page.getByRole('region', { name: 'Appointments table' }).getByRole('link').first().click();
  await expect(page.getByRole('button', { name: 'Check in' })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test('a failed count is said quietly on Appointments and can be asked again; it does not hide the list', async ({ page }) => {
  await setup(page);
  let failing = false;
  await page.route(LIST, (r) => (failing && !new URL(r.request().url()).searchParams.has('from') ? r.fulfill(refuse(500, 'SERVER_ERROR')) : r.fallback()));
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
  failing = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'We could not check for bookings that wait for an answer.' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient');
  await expect(nav(page)).toHaveText('Appointments');
  await scan(page);
  failing = false;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
  await expect(page.getByText('We could not check')).toHaveCount(0);
});

test('approving asks first, says a new time is still needed, sends once and clears the count', async ({ page }) => {
  const server = await setup(page, { needs_rescheduling: true });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  server.reply = async (r) => { await held; apply(server, r.request()); await r.fulfill(answer(server.booking)); };
  await openBooking(page);
  await expect(card(page)).toContainText('5 hours 20 minutes left');
  await expect(card(page)).toContainText('This visit needs a new time');
  await expect(nav(page)).toContainText('(1 to answer)');
  await scan(page);

  await approveButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this booking?' });
  await expect(dialog).toContainText('approving does not move it');
  await scan(page);
  await dialog.getByRole('button', { name: 'Approve booking' }).click();
  await expect(dialog.getByRole('button', { name: 'Approve booking' })).toHaveAttribute('aria-busy', 'true');
  await dialog.getByRole('button', { name: 'Approve booking' }).click({ force: true });
  await expect(page.getByText('Booking approved')).toHaveCount(0);
  release();

  await expect(page.getByText('Booking approved. It is now confirmed. It still needs a new time.')).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
  expect(server.sent).toHaveLength(1);
  expect(server.sent[0].url).toContain('/approve');
  expect(server.sent[0].key).toBeTruthy();
});

test('declining says what the patient reads and that no reason is sent; cancel sends nothing', async ({ page }) => {
  const server = await setup(page);
  await openBooking(page);
  await declineButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Decline this booking?' });
  await expect(dialog).toContainText('“The clinic did not approve your appointment request. Open the app for details.” No reason is sent.');
  await scan(page);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(server.sent).toEqual([]);
  await declineButton(page).press('Enter');
  await dialog.getByRole('button', { name: 'Decline booking' }).press('Enter');
  await expect(page.getByText('Booking declined. The time is released.')).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  expect(server.sent.map((s) => s.url.split('/').pop())).toEqual(['decline']);
});

test('no answer: the booking is read again before it can be sent again, with the same key', async ({ page }) => {
  const server = await setup(page);
  server.reply = (r) => r.abort();
  await openBooking(page);
  await approveButton(page).click();
  const reads = server.reads;
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.getByText('No answer to your approval yet. It may or may not have gone through.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => server.reads).toBe(reads + 1);
  await expect(approveButton(page)).toHaveCount(0);
  // The pressed button is gone with the dialog: the keyboard goes to what happened.
  await expect(page.locator('.outcome')).toContainText('We got no answer from the server.');
  await expect(page.locator('.outcome')).toBeFocused();
  await scan(page);
  server.reply = null;
  await page.getByRole('button', { name: 'Try approval again' }).click();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Booking approved.')).toBeVisible();
  expect(server.sent).toHaveLength(2);
  expect(server.sent[1].key).toBe(server.sent[0].key);
});

test('no answer to a decline that was saved: the read settles it and nothing is sent again', async ({ page }) => {
  const server = await setup(page);
  server.reply = (r) => { apply(server, r.request()); return r.abort(); };
  await openBooking(page);
  await declineButton(page).click();
  await page.getByRole('button', { name: 'Decline booking' }).click();
  await expect(page.getByText('Checked: this booking is now declined.')).toBeVisible();
  await expect(page.getByRole('button', { name: /again/ })).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
  expect(server.sent).toHaveLength(1);
});

const refusals: { name: string; reply: ReturnType<typeof refuse>; over?: Record<string, unknown>; text: string }[] = [
  { name: 'already answered', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'not_waiting_approval', 'CONFIRMED'), text: 'This booking had already been answered or cancelled: it is now confirmed. Your request changed nothing.' },
  { name: 'too late', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed', 'PENDING_CONFIRMATION'), over: { starts_at: '2030-01-11T01:00:00Z' }, text: 'Too late: the time to answer has passed, so the booking expires and the time is released.' },
  { name: 'visit started', reply: refuse(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed', 'PENDING_CONFIRMATION'), over: { starts_at: '2020-01-11T01:00:00Z' }, text: 'Too late: the visit time has already started' },
  { name: 'no longer allowed', reply: refuse(403, 'FORBIDDEN'), text: 'You can no longer answer this booking.' },
  { name: 'gone', reply: refuse(404, 'NOT_FOUND'), text: 'This booking is no longer available to you.' },
  { name: 'two-step sign-in needed', reply: refuse(401, 'MFA_REQUIRED'), text: 'Set up two-step sign-in before you answer bookings.' },
];

for (const { name, reply, over, text } of refusals) {
  test(`a refusal is explained and the booking read again: ${name}`, async ({ page }) => {
    const server = await setup(page, over);
    server.reply = (r) => {
      if (name === 'already answered') server.booking = { ...server.booking, status: 'CONFIRMED', confirm_by: undefined, allowed_actions: [] };
      return r.fulfill(reply);
    };
    await openBooking(page);
    await approveButton(page).click();
    const reads = server.reads;
    await page.getByRole('button', { name: 'Approve booking' }).click();
    await expect(page.locator('.outcome')).toContainText(text);
    await expect(page.locator('.outcome')).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => server.reads).toBeGreaterThan(reads);
    // Someone else being quicker is not an alarm.
    if (name === 'already answered') await expect(page.locator('.outcome [role="alert"]')).toHaveCount(0);
    if (name === 'two-step sign-in needed') await expect(page.getByRole('link', { name: 'Set up two-step sign-in' })).toHaveAttribute('href', '/mfa/setup');
    await scan(page);
  });
}

test('the buttons appear only when the server offers them', async ({ page }) => {
  const server = await setup(page, { allowed_actions: ['cancel'] });
  await openBooking(page);
  await expect(card(page)).toContainText('Your account cannot answer this booking.');
  await expect(approveButton(page)).toHaveCount(0);
  await expect(declineButton(page)).toHaveCount(0);

  server.booking = { ...server.booking, confirm_by: later(-60_000) };
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(card(page)).toContainText('The time to answer has passed.');
  // Past its deadline it is no longer counted as waiting.
  await expect(nav(page)).toHaveText('Appointments');
});

test('an account without a clinic role asks nothing about waiting bookings', async ({ page }) => {
  await setup(page, {}, ['ADMIN']);
  const asked: string[] = [];
  page.on('request', (r) => { if (LIST.test(r.url())) asked.push(r.url()); });
  await page.goto('/notifications');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  expect(asked).toEqual([]);
});

test('the count is not asked again within a minute of the last answer, but always after Refresh or an answer', async ({ page }) => {
  await page.clock.install();
  const server = await setup(page);
  const counted = await withClinics(page, 12);
  await page.goto('/notifications');
  await expect(nav(page)).toHaveText(/to answer/, { timeout: 60_000 });
  expect(counted).toHaveLength(12);

  await goTo(page, 'Appointments', 'Appointments');
  await goTo(page, 'Notifications', 'Notifications');
  await goTo(page, 'Appointments', 'Appointments');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('region', { name: 'Appointments table' })).toBeVisible();
  expect(counted).toHaveLength(12);

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => counted.length).toBe(24);

  await page.getByRole('link', { name: 'Review and answer booking MC-TEST01' }).first().click();
  await approveButton(page).click();
  expect(counted).toHaveLength(24);
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect.poll(() => counted.length).toBe(36);
  await expect(card(page)).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
  // Once per answer: the booking read again after it does not take the count a second time.
  await page.waitForTimeout(500);
  expect(counted).toHaveLength(36);
  expect(server.sent).toHaveLength(1);

  await page.clock.fastForward(61_000);
  await goTo(page, 'Notifications', 'Notifications');
  await expect.poll(() => counted.length).toBe(48);
});

test('a Refresh that has no answer yet is asked again on the next page', async ({ page }) => {
  await setup(page);
  const counted = await withClinics(page, 1);
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText(/to answer/, { timeout: 60_000 });
  const before = counted.length;
  await page.route(LIST, (r) => (new URL(r.request().url()).searchParams.has('from') ? r.fallback() : new Promise<void>(() => {})));
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => counted.length).toBe(before + 1);
  await goTo(page, 'Notifications', 'Notifications');
  await expect.poll(() => counted.length).toBe(before + 2);
});

for (const [clock, offset] of [['fast', 3_600_000], ['slow', -3_600_000]] as const) {
  test(`a computer clock one hour ${clock} changes neither what is counted nor the time left`, async ({ page }) => {
    await page.clock.install({ time: Date.now() + offset });
    const inHalfAnHour = later(30 * 60_000);
    const server = await setup(page, { confirm_by: later(40 * 60_000 + 55_000), starts_at: inHalfAnHour });
    const wanted = (r: Route) => !new URL(r.request().url()).searchParams.has('from');
    await page.route(LIST, (r) => (wanted(r) ? r.fulfill(dated(answer([server.booking], { next_cursor: null }))) : r.fallback()));
    await page.route(DETAIL, (r) => r.fulfill(dated(answer(server.booking))));
    await page.goto('/appointments');
    await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
    await expect(page.getByRole('region', { name: 'Waiting for your answer (1)' })).toContainText(', 40 minutes left');
    await page.getByRole('link', { name: 'Review and answer booking MC-TEST01' }).click();
    await expect(card(page)).toContainText(', 40 minutes left');

    // Too late to answer, but the visit has not started by the server's clock.
    server.reply = (r) => r.fulfill(dated(refuse(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed', 'PENDING_CONFIRMATION')));
    await approveButton(page).click();
    await page.getByRole('button', { name: 'Approve booking' }).click();
    await expect(page.locator('.outcome')).toContainText('Too late: the time to answer has passed');
  });
}

const EXPIRED = 'Too late: nobody answered in time, so this booking expired and the time was released.';
const expire = (server: Server) => { server.booking = { ...server.booking, status: 'EXPIRED', confirm_by: undefined, allowed_actions: [] }; };

test('a booking that expired is said to have expired, on a first try', async ({ page }) => {
  const server = await setup(page);
  server.reply = (r) => { expire(server); return r.fulfill(refuse(409, 'INVALID_STATE_TRANSITION', 'not_waiting_approval', 'EXPIRED')); };
  await openBooking(page);
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.locator('.outcome')).toContainText(EXPIRED);
  await expect(page.locator('.outcome')).not.toContainText('answered or cancelled');
  await scan(page);
});

test('a booking that expired is said to have expired, after no answer', async ({ page }) => {
  const server = await setup(page);
  server.reply = (r) => { expire(server); return r.abort(); };
  await openBooking(page);
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.locator('.outcome')).toContainText(EXPIRED);
  await expect(page.locator('.outcome')).not.toContainText('answered or cancelled');
});

test('the deadline passes with the page open: it is said, and a press is refused and explained', async ({ page }) => {
  await page.clock.install();
  const server = await setup(page, { confirm_by: later(2 * 60_000 + 55_000), starts_at: '2030-01-11T01:00:00Z' });
  await openBooking(page);
  await expect(card(page)).toContainText('2 minutes left');
  await page.clock.fastForward('04:00');
  await expect(card(page)).toContainText('time has passed');
  await expect(nav(page)).toHaveText('Appointments');
  server.reply = (r) => r.fulfill(refuse(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed', 'PENDING_CONFIRMATION'));
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.locator('.outcome')).toContainText('Too late: the time to answer has passed');
});

/** Answers each clinic by its number: a booking, nothing, 403 or 500. */
async function perClinic(page: Page, server: Server, replies: ('booking' | 'none' | 403 | 500)[]) {
  const all = clinics(replies.length);
  await page.route(LIST, (r) => {
    const query = new URL(r.request().url()).searchParams;
    if (query.has('from')) return r.fallback();
    const at = all.findIndex((c) => c.id === query.get('clinic_id'));
    const what = replies[at];
    if (what === 403 || what === 500) return r.fulfill(refuse(what, what === 403 ? 'FORBIDDEN' : 'SERVER_ERROR'));
    const location = { ...appointment.location, clinic_id: all[at].id, clinic_name: all[at].name, name: 'Main branch' };
    const rows = what === 'booking' ? [{ ...server.booking, id: `${APPOINTMENT_ID.slice(0, -1)}${at}`, reference_code: `MC-TEST0${at}`, location }] : [];
    return r.fulfill(answer(rows, { next_cursor: null }));
  });
}

test('several clinics add up, one that answers 403 is left out, and each booking names its clinic', async ({ page }) => {
  const server = await setup(page);
  await withClinics(page, 4);
  await perClinic(page, server, ['booking', 403, 'booking', 'none']);
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText('Appointments (2 to answer)', { timeout: 60_000 });
  const waiting = page.getByRole('region', { name: 'Waiting for your answer (2)' });
  await expect(waiting.getByRole('listitem').filter({ hasText: 'MC-TEST00' })).toContainText('Clinic 1 · Main branch');
  await expect(waiting.getByRole('listitem').filter({ hasText: 'MC-TEST02' })).toContainText('Clinic 3 · Main branch');
  await expect(page.getByText('We could not check')).toHaveCount(0);
  await scan(page);
});

test('one clinic that fails with nothing waiting is not an error on Appointments', async ({ page }) => {
  const server = await setup(page, { status: 'CONFIRMED', confirm_by: undefined });
  const counted = await withClinics(page, 3);
  await perClinic(page, server, ['none', 500, 'none']);
  const failed = page.waitForResponse((r) => r.status() === 500);
  await page.goto('/appointments');
  await failed;
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient', { timeout: 60_000 });
  await expect.poll(() => counted.length).toBeGreaterThanOrEqual(3);
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/could not check|Waiting for your answer/)).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
});

test('one clinic fails and another has a booking: it is listed, with a quiet note, and the count is a minimum', async ({ page }) => {
  const server = await setup(page);
  await withClinics(page, 3);
  await perClinic(page, server, ['booking', 500, 'none']);
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText('Appointments (1+ to answer)', { timeout: 60_000 });
  await expect(page.getByRole('region', { name: 'Waiting for your answer (1+)' })).toContainText('MC-TEST00');
  await expect(page.getByRole('status').filter({ hasText: 'We could not check every clinic for bookings that wait for an answer.' })).toBeVisible();
  // The clinic that did not answer is not “more pages”.
  await expect(page.getByText('There are more.')).toHaveCount(0);
  await scan(page);
});

test('another account signing in during an answer never sees the earlier count, and is asked for at once', async ({ page }) => {
  const server = await setup(page);
  const counted = await withClinics(page, 1);
  await openBooking(page);
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  server.reply = async (r) => { await held; apply(server, r.request()); await r.fulfill(answer(server.booking)).catch(() => {}); };
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect.poll(() => server.sent.length).toBe(1);
  const before = counted.length;

  await page.route(LIST, (r) => r.fulfill(answer([], { next_cursor: null })));
  await page.route(DETAIL, (r) => r.fulfill(refuse(404, 'NOT_FOUND')));
  await page.route('**/api/v1/auth/me', (r) => r.fulfill(answer({ id: '01a1ec01-0000-7000-8000-00000000b0ff', email: 'other@example.test', roles: ['CLINIC_STAFF'] })));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('other@example.test')).toBeVisible();
  await expect.poll(() => counted.length).toBeGreaterThan(before);
  release();
  await expect(nav(page)).toHaveText('Appointments');
  await expect(page.getByText('Booking approved')).toHaveCount(0);
});
