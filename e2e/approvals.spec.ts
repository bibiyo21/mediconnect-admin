import { expect, test, type Page, type Request, type Route } from '@playwright/test';
import { APPOINTMENT_ID, appointment, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { anAccount, type Data } from '../tests/contract';

/** Clinic approval (booking fees increment 6): what waits, until when, and the answer. Synthetic data only. */
const LIST = /\/api\/v1\/appointments(\?.*)?$/;
const AWAITING = /\/api\/v1\/appointments\/awaiting-answer(\?.*)?$/;
const DETAIL = /\/api\/v1\/appointments\/(?!awaiting-answer)[^/]+$/;
const ANSWER = /\/api\/v1\/appointments\/[^/]+\/(approve|decline)$/;

const body = (status: number, data: object) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
/** A made-up success, with its type: `answer<Data<'/path'>>(...)`. */
const answer = <T = never,>(data: NoInfer<T>, meta: object = {}) => body(200, { success: true, data, meta, message: null });
const refuse = (status: number, code: string, reason?: string, current?: string) =>
  body(status, { success: false, message: 'x', code, ...(reason ? { reason_code: reason } : {}), errors: current ? { current_status: [current] } : {}, request_id: null });

/** As the API answers: with its own time, which a browser on another origin may read (config/cors.php). */
const dated = (response: ReturnType<typeof body>) => ({ ...response, headers: { date: new Date().toUTCString(), 'access-control-expose-headers': 'Date' } });

const clinics = (n: number) => Array.from({ length: n }, (_, i) => ({
  id: i === 0 ? appointment.location.clinic_id : `01a1ec01-0000-7000-8000-0000000cc0${String(i).padStart(2, '0')}`, name: `Clinic ${i + 1}`, slug: `clinic-${i + 1}`,
  status: 'ACTIVE', organization: { id: 'o1', name: 'Santos Medical Group', organization_type: 'CLINIC_GROUP' }, location_count: 1, cities: ['Makati'],
}));

/** The person works at these clinics. */
const withClinics = (page: Page, n: number) => page.route('**/api/v1/me/clinics', (r) => r.fulfill(answer<Data<'/me/clinics'>>(clinics(n))));

/** `rows` of each question about what waits: '0' for the numbers only, null when the bookings are wanted too. */
function questions(page: Page) {
  const asked: (string | null)[] = [];
  page.on('request', (r) => { if (AWAITING.test(r.url())) asked.push(new URL(r.url()).searchParams.get('rows')); });
  return asked;
}

const goTo = async (page: Page, link: string, heading: string) => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: new RegExp(`^${link}`) }).click();
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 60_000 });
};

/** 5 hours 20 minutes from now, and a little more so the minutes do not tick over while the page loads. */
const later = (ms = (5 * 60 + 20) * 60_000 + 55_000) => new Date(Date.now() + ms).toISOString();

type Booking = Data<'/appointments/{id}'>;

interface Server {
  booking: Booking;
  /** Further bookings that wait, in the order the server holds them. */
  others: Booking[];
  reads: number;
  sent: { url: string; key: string | undefined }[];
  /** What the next answer does; by default it is applied. */
  reply: ((r: Route) => Promise<void>) | null;
}

/** As GET /appointments/awaiting-answer: what can still be answered, 100 at most, the first 20 and no row with `rows=0`. */
function awaiting(server: Server, url: string) {
  const all = [server.booking, ...server.others].filter((b) => b.status === 'PENDING_CONFIRMATION' && Date.parse(b.confirm_by as string) > Date.now());
  const nearest = all.length ? all.map((b) => b.confirm_by as string).sort()[0] : null;
  const rows = new URL(url).searchParams.get('rows') === '0' ? {} : { appointments: all.slice(0, 20) };
  return answer<Data<'/appointments/awaiting-answer'>>({ count: Math.min(all.length, 100), nearest_confirm_by: nearest, ...rows });
}

/** More bookings that wait, each with a later deadline than the one before. */
const more = (n: number, over: (i: number) => Partial<Booking> = () => ({})): Booking[] => Array.from({ length: n }, (_, i) => ({
  ...appointment, id: `01a1ef01-0000-7000-8000-000000b${String(i).padStart(5, '0')}`, reference_code: `MC-W${String(i).padStart(3, '0')}`,
  status: 'PENDING_CONFIRMATION', confirm_by: later((6 * 60 + i) * 60_000), needs_rescheduling: false,
  history: [], doctor_service_mode_id: 'mode1', reschedule_proposal: null, allowed_actions: [], coverage: null, clinic_payment: null, ...over(i),
}));

async function setup(page: Page, over: Partial<Booking> = {}, roles = ['CLINIC_STAFF']) {
  const server: Server = {
    booking: {
      ...appointment, status: 'PENDING_CONFIRMATION', confirm_by: later(), needs_rescheduling: false, history: [], doctor_service_mode_id: 'mode1',
      reschedule_proposal: null, allowed_actions: ['cancel', 'approve', 'decline'], coverage: null, clinic_payment: null, ...over,
    },
    others: [], reads: 0, sent: [], reply: null,
  };
  await mockApi(page, { roles });
  await page.route(LIST, (r) => {
    const wanted = new URL(r.request().url()).searchParams.get('status');
    const rows = !wanted || wanted === server.booking.status ? [server.booking] : [];
    return r.fulfill(answer<Data<'/appointments'>>(rows, { next_cursor: null }));
  });
  await page.route(DETAIL, (r) => { server.reads += 1; return r.fulfill(answer<Booking>(server.booking)); });
  await page.route(AWAITING, (r) => r.fulfill(awaiting(server, r.request().url())));
  await page.route(ANSWER, (r) => {
    server.sent.push({ url: r.request().url(), key: r.request().headers()['idempotency-key'] });
    if (server.reply) return server.reply(r);
    apply(server, r.request());
    return r.fulfill(answer<Booking>(server.booking));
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

test('the count is in the navigation on any page from numbers alone, and Appointments lists what waits and until when', async ({ page }) => {
  await setup(page, { needs_rescheduling: true });
  const asked = questions(page);
  const elsewhere: string[] = [];
  page.on('request', (r) => { if (LIST.test(r.url()) || r.url().endsWith('/me/clinics')) elsewhere.push(r.url()); });
  await page.goto('/notifications');
  await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  // One question, with no patient in the answer, and nothing per clinic.
  expect(asked).toEqual(['0']);
  expect(elsewhere).toEqual([]);

  await nav(page).click();
  const waiting = page.getByRole('region', { name: 'Waiting for your answer (1)' });
  await expect(waiting).toContainText('Testa Patient');
  await expect(waiting).toContainText(/Answer by .+\(Asia\/Manila\), 5 hours 20 minutes left/);
  await expect(waiting).toContainText('Needs a new time');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Answer by');
  expect(asked).toEqual(['0', null]);
  await scan(page);

  await page.getByRole('link', { name: 'Review and answer booking MC-TEST01' }).click();
  await expect(approveButton(page)).toBeVisible();
  expect(page.url()).toMatch(new RegExp(`/appointments/${APPOINTMENT_ID}$`));
});

for (const total of [1, 20, 21, 100]) {
  test(`with ${total} waiting: the count, the first 20 in the server’s order and whether there are more`, async ({ page }) => {
    const server = await setup(page);
    // Not in deadline order: the console shows what the server chose, as it ordered it.
    server.others = more(total - 1).reverse();
    const wanted = [server.booking, ...server.others].slice(0, 20).map((b) => b.reference_code as string);
    const count = total === 100 ? '100+' : String(total);
    await page.goto('/notifications');
    await expect(nav(page)).toHaveText(`Appointments (${count} to answer)`, { timeout: 60_000 });
    await nav(page).click();
    const waiting = page.getByRole('region', { name: `Waiting for your answer (${count})` });
    await expect(waiting.getByRole('listitem')).toHaveCount(wanted.length);
    expect(await waiting.locator('li .doc__head .small').allTextContents()).toEqual(wanted);
    await expect(waiting.getByText('There are more. Choose “Waiting for confirmation” under Status, with all your locations and no To date.')).toHaveCount(total > 20 ? 1 : 0);
    if (total === 100) await scan(page);
  });
}

test('with nothing waiting the console looks as before', async ({ page }) => {
  await setup(page, { status: 'CONFIRMED', confirm_by: undefined, allowed_actions: ['check_in'] });
  await page.goto('/appointments');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient', { timeout: 60_000 });
  await expect(nav(page)).toHaveText('Appointments');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/waiting for your answer|Answer by|could not check/i)).toHaveCount(0);
  await page.getByRole('region', { name: 'Appointments table' }).getByRole('link').first().click();
  await expect(page.getByRole('button', { name: 'Check in' })).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});

test('a failed count is said quietly on Appointments and can be asked again; it does not hide the list', async ({ page }) => {
  await setup(page);
  let failing = false;
  await page.route(AWAITING, (r) => (failing ? r.fulfill(refuse(500, 'SERVER_ERROR')) : r.fallback()));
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

test('a failure before anything was seen to wait stays silent', async ({ page }) => {
  await setup(page);
  await page.route(AWAITING, (r) => r.fulfill(refuse(429, 'RATE_LIMITED')));
  const failed = page.waitForResponse((r) => r.status() === 429);
  await page.goto('/appointments');
  await failed;
  await expect(page.getByRole('region', { name: 'Appointments table' })).toContainText('Testa Patient', { timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/could not check|Waiting for your answer|Too many attempts/)).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
});

test('an account that may no longer answer has nothing waiting, and no error', async ({ page }) => {
  await setup(page);
  let refused = false;
  await page.route(AWAITING, (r) => (refused ? r.fulfill(refuse(403, 'FORBIDDEN')) : r.fallback()));
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
  refused = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(nav(page)).toHaveText('Appointments');
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByText(/could not check|permission/)).toHaveCount(0);
});

test('approving asks first, says a new time is still needed, sends once and clears the count', async ({ page }) => {
  const server = await setup(page, { needs_rescheduling: true });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  server.reply = async (r) => { await held; apply(server, r.request()); await r.fulfill(answer<Booking>(server.booking)); };
  await openBooking(page);
  await expect(card(page)).toContainText('5 hours 20 minutes left');
  await expect(card(page)).toContainText('This visit needs a new time');
  await expect(nav(page)).toContainText('(1 to answer)');
  await scan(page);

  await approveButton(page).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this booking?' });
  await expect(dialog).toContainText('they are told the clinic approved it, but that the time may have to change.');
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
  await approveButton(page).click();
  const approving = page.getByRole('dialog', { name: 'Approve this booking?' });
  await expect(approving).toContainText('The booking becomes confirmed, and they are told the clinic approved it.');
  await expect(approving).not.toContainText('may have to change');
  await approving.getByRole('button', { name: 'Cancel' }).click();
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

const refusals: { name: string; reply: ReturnType<typeof refuse>; over?: Partial<Booking>; text: string }[] = [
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
  page.on('request', (r) => { if (AWAITING.test(r.url())) asked.push(r.url()); });
  await page.goto('/notifications');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
  expect(asked).toEqual([]);
});

test('one question for each page change and tab return, and at once after Refresh or an answer', async ({ page }) => {
  const server = await setup(page);
  await withClinics(page, 12);
  const asked = questions(page);
  await page.goto('/notifications');
  await expect(nav(page)).toHaveText(/to answer/, { timeout: 60_000 });
  await goTo(page, 'Appointments', 'Appointments');
  await expect(page.getByRole('region', { name: 'Appointments table' })).toBeVisible();
  await goTo(page, 'Notifications', 'Notifications');
  await expect.poll(() => asked).toEqual(['0', null, '0']);
  // Answered elsewhere a moment ago: coming back to the tab says so.
  server.others = more(1);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(nav(page)).toHaveText('Appointments (2 to answer)');
  server.others = [];
  await goTo(page, 'Appointments', 'Appointments');
  await expect(page.getByRole('region', { name: 'Waiting for your answer (1)' })).toBeVisible();
  expect(asked).toHaveLength(5);

  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => asked.length).toBe(6);

  await page.getByRole('link', { name: 'Review and answer booking MC-TEST01' }).click();
  await expect(approveButton(page)).toBeVisible();
  expect(asked).toHaveLength(7);
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments');
  // Once per answer: the booking read again after it does not ask a second time.
  await page.waitForTimeout(500);
  expect(asked).toHaveLength(8);
  expect(server.sent).toHaveLength(1);
});

test('a question with no answer is replaced by the next one', async ({ page }) => {
  await setup(page);
  let hang = false;
  await page.route(AWAITING, (r) => (hang ? new Promise<void>(() => {}) : r.fallback()));
  const asked = questions(page);
  await page.goto('/appointments');
  await expect(nav(page)).toHaveText(/to answer/, { timeout: 60_000 });
  const before = asked.length;
  hang = true;
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect.poll(() => asked.length).toBe(before + 1);
  hang = false;
  await goTo(page, 'Notifications', 'Notifications');
  await expect.poll(() => asked.length).toBe(before + 2);
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
});

for (const [clock, offset] of [['fast', 3_600_000], ['slow', -3_600_000]] as const) {
  test(`a computer clock one hour ${clock} changes neither what is counted nor the time left`, async ({ page }) => {
    await page.clock.install({ time: Date.now() + offset });
    const inHalfAnHour = later(30 * 60_000);
    const server = await setup(page, { confirm_by: later(40 * 60_000 + 55_000), starts_at: inHalfAnHour });
    await page.route(AWAITING, (r) => r.fulfill(dated(awaiting(server, r.request().url()))));
    await page.route(DETAIL, (r) => r.fulfill(dated(answer<Booking>(server.booking))));
    // Numbers only: the nearest deadline is judged by the server's clock too.
    await page.goto('/notifications');
    await expect(nav(page)).toHaveText('Appointments (1 to answer)', { timeout: 60_000 });
    await nav(page).click();
    await expect(nav(page)).toHaveText('Appointments (1 to answer)');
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

test('a deadline that passes on an open page lowers the count without asking again', async ({ page }) => {
  await page.clock.install();
  const server = await setup(page, { confirm_by: later(2 * 60_000 + 55_000) });
  server.others = more(1);
  const asked = questions(page);
  await page.goto('/notifications');
  await expect(nav(page)).toHaveText('Appointments (2 to answer)', { timeout: 60_000 });
  await page.clock.fastForward('04:00');
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
  expect(asked).toEqual(['0']);
});

test('a listed booking whose deadline passes leaves the list and the count', async ({ page }) => {
  await page.clock.install();
  const server = await setup(page, { confirm_by: later(2 * 60_000 + 55_000) });
  server.others = more(1);
  await page.goto('/appointments');
  const listed = (n: number) => page.getByRole('region', { name: `Waiting for your answer (${n})` }).getByRole('listitem');
  await expect(listed(2)).toHaveCount(2, { timeout: 60_000 });
  await page.clock.fastForward('04:00');
  await expect(listed(1)).toHaveCount(1);
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
});

test('too late before the page’s next minute: nothing on the page still says there is time', async ({ page }) => {
  const server = await setup(page, { confirm_by: later(8_000), starts_at: '2030-01-11T01:00:00Z' });
  await openBooking(page);
  await expect(card(page)).toContainText('less than a minute left');
  await page.waitForTimeout(8_500);
  server.reply = (r) => {
    server.booking = { ...server.booking, allowed_actions: ['cancel'] };
    return r.fulfill(refuse(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed', 'PENDING_CONFIRMATION'));
  };
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.locator('.outcome')).toContainText('Too late: the time to answer has passed');
  await expect(card(page)).toContainText('The time to answer has passed.', { timeout: 3_000 });
  await expect(card(page)).not.toContainText('less than a minute');
  await expect(card(page)).not.toContainText('Your account cannot answer');
  await expect(nav(page)).toHaveText('Appointments');
});

test('bookings of several clinics each name their clinic, also where the locations share a name', async ({ page }) => {
  const at = (n: number) => ({ location: { ...appointment.location, clinic_name: `Clinic ${n}`, name: 'Main branch' } });
  const server = await setup(page, at(1));
  server.others = more(1, () => at(2));
  await withClinics(page, 2);
  await page.goto('/appointments');
  const waiting = page.getByRole('region', { name: 'Waiting for your answer (2)' });
  await expect(waiting.getByRole('listitem').filter({ hasText: 'MC-TEST01' })).toContainText('Clinic 1 · Main branch', { timeout: 60_000 });
  await expect(waiting.getByRole('listitem').filter({ hasText: 'MC-W000' })).toContainText('Clinic 2 · Main branch');
  await scan(page);
});

test('another account signing in during an answer never sees the earlier count, and is asked for at once', async ({ page }) => {
  const server = await setup(page);
  const asked = questions(page);
  await openBooking(page);
  await expect(nav(page)).toHaveText('Appointments (1 to answer)');
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  server.reply = async (r) => { await held; apply(server, r.request()); await r.fulfill(answer<Booking>(server.booking)).catch(() => {}); };
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect.poll(() => server.sent.length).toBe(1);
  const before = asked.length;

  await page.route(AWAITING, (r) => r.fulfill(answer<Data<'/appointments/awaiting-answer'>>({ count: 0, nearest_confirm_by: null })));
  await page.route(DETAIL, (r) => r.fulfill(refuse(404, 'NOT_FOUND')));
  await page.route('**/api/v1/auth/me', (r) => r.fulfill(answer<Data<'/auth/me'>>(anAccount({ id: '01a1ec01-0000-7000-8000-00000000b0ff', email: 'other@example.test', roles: ['CLINIC_STAFF'] }))));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('other@example.test')).toBeVisible();
  await expect.poll(() => asked.length).toBeGreaterThan(before);
  release();
  await expect(nav(page)).toHaveText('Appointments');
  await expect(page.getByText('Booking approved')).toHaveCount(0);
});

test('when every listed booking has passed and others wait, the card stays and Refresh lists them (W-10)', async ({ page }) => {
  await page.clock.install();
  const soon = later(2 * 60_000 + 55_000);
  const server = await setup(page, { confirm_by: soon });
  server.others = more(21, (i) => (i < 19 ? { confirm_by: soon } : {}));
  await page.goto('/appointments');
  await expect(page.getByRole('region', { name: 'Waiting for your answer (22)' }).getByRole('listitem')).toHaveCount(20, { timeout: 60_000 });
  await page.clock.fastForward('04:00');
  const left = page.getByRole('region', { name: 'Waiting for your answer (2)' });
  await expect(left.getByText('There are more. Refresh to see them.')).toBeVisible();
  await expect(left.getByRole('listitem')).toHaveCount(0);
  await expect(nav(page)).toHaveText('Appointments (2 to answer)');
  await page.setViewportSize({ width: 320, height: 640 });
  await scan(page);
  // What the server answers by then: the passed ones are gone.
  server.booking = { ...server.booking, status: 'EXPIRED', confirm_by: undefined, allowed_actions: [] };
  server.others = server.others.slice(19);
  await left.getByRole('button', { name: 'Refresh' }).press('Enter');
  await expect(left.getByRole('listitem')).toHaveCount(2);
  await expect(left.getByText('There are more.', { exact: false })).toHaveCount(0);
  await expect(left.getByRole('link', { name: 'Review and answer booking MC-W019' })).toBeFocused();
});

test('a Refresh that finds nothing does not take the keyboard when a booking waits later (F-6)', async ({ page }) => {
  await page.clock.install();
  const soon = later(2 * 60_000 + 55_000);
  const server = await setup(page, { confirm_by: soon });
  server.others = more(21, () => ({ confirm_by: soon }));
  await page.goto('/appointments');
  await expect(page.getByRole('region', { name: 'Waiting for your answer (22)' }).getByRole('listitem')).toHaveCount(20, { timeout: 60_000 });
  await page.clock.fastForward('04:00');
  const left = page.getByRole('region', { name: 'Waiting for your answer (2)' });
  // By then nothing waits.
  server.booking = { ...server.booking, status: 'EXPIRED', confirm_by: undefined, allowed_actions: [] };
  server.others = [];
  await left.getByRole('button', { name: 'Refresh' }).press('Enter');
  await expect(page.getByText('Waiting for your answer', { exact: false })).toHaveCount(0);

  const status = page.getByLabel('Status');
  await status.focus();
  server.others = more(1);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('region', { name: 'Waiting for your answer (1)' }).getByRole('listitem')).toHaveCount(1);
  await expect(status).toBeFocused();
});

/** The approval is saved and the patient cancels before the booking is read again (check-fees27 C-1). */
test('approved and cancelled at the same moment: the notice says what the booking is now, not that it is confirmed', async ({ page }) => {
  const server = await setup(page, { needs_rescheduling: true });
  server.reply = (r) => {
    const approved: Booking = { ...server.booking, status: 'CONFIRMED', confirm_by: undefined, allowed_actions: [] };
    server.booking = { ...approved, status: 'CANCELLED', cancellation_reason: null };
    return r.fulfill(answer<Booking>(approved));
  };
  await openBooking(page);
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.locator('.outcome')).toHaveText('Booking approved. It is now cancelled.');
  await expect(page.locator('.outcome')).toBeFocused();
  await expect(page.locator('main')).not.toContainText(/now confirmed|still needs a new time/);
});

test('approved but the booking cannot be read again: the notice does not say it is confirmed', async ({ page }) => {
  const server = await setup(page);
  server.reply = async (r) => {
    await page.route(DETAIL, (x) => x.fulfill(refuse(500, 'SERVER_ERROR')));
    await r.fulfill(answer<Booking>({ ...server.booking, status: 'CONFIRMED', confirm_by: undefined, allowed_actions: [] }));
  };
  await openBooking(page);
  await approveButton(page).click();
  await page.getByRole('button', { name: 'Approve booking' }).click();
  await expect(page.getByText('Something went wrong on our side')).toBeVisible();
  await expect(page.locator('.outcome')).toHaveText('Booking approved.');
});
