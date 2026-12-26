import { expect, test, type Page } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import type { paths } from '@mediconnect/api-client';
import { type Data, type Schema } from '../tests/contract';

/** A clinic's booking settings (booking fees increment 16), for its manager. Synthetic data only. */
const CLINIC_ID = '01a1ec01-0000-7000-8000-00000000c001';
const LOCATION = '01a1ec01-0000-7000-8000-00000000l001';
const PAGE = `/clinics/${CLINIC_ID}/booking-settings`;
const LIST = /\/api\/v1\/clinics\/[^/]+\/booking-policies$/;
const HISTORY = /\/api\/v1\/clinics\/[^/]+\/booking-policies\/history(\?.*)?$/;
const EFFECT = 'These settings are not used yet. You can prepare them now; bookings and payments stay as they are until MediConnect switches this on.';

const body = (status: number, data: object) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
type Policy = Schema<'BookingPolicyResource'>;
type Settings = Policy['settings'];
type Version = Schema<'BookingPolicyVersionResource'>;
type Put = paths['/clinics/{clinicId}/booking-policies']['put']['requestBody']['content']['application/json'];
/** A made-up success, with its type: `answer<Data<'/path'>>(...)`. */
const answer = <T = never,>(data: NoInfer<T>, meta: object = {}) => body(200, { success: true, data, meta, message: null });
const refuse = (status: number, code: string, message: string, errors: Record<string, string[]> = {}) => body(status, { success: false, message, errors, code, request_id: null });

const none: Settings = {
  approval_mode: null, pay_at_clinic: null, desk_methods: null, cancellation_rule: null,
  reservation_fee_type: null, reservation_fee_amount: null, reservation_fee_basis_points: null, reservation_fee_deductible: null,
  followup_rule: null, followup_basis_points: null, followup_applies_to: null, followup_scope: null, followup_window_days: null,
  free_cancellation_hours: null,
};
const policy = (over: Partial<Policy> = {}, settings: Partial<Settings> = {}): Policy => ({ scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, clinic_location_id: LOCATION, version: 0, effective_from: null, settings: { ...none, ...settings }, ...over });
const saved = (settings: Partial<Settings>, version = 2) => policy({ version, effective_from: '2026-12-20T02:00:00+00:00' }, settings);
const version = (over: Partial<Version> = {}): Version => ({ scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, clinic_location_id: LOCATION, version: 1, effective_from: '2026-12-20T02:00:00+00:00', effective_until: null, changed_by: 'u1', changed: ['approval_mode', 'reservation_fee_type', 'reservation_fee_amount'], settings: { ...none, approval_mode: 'MANUAL', reservation_fee_type: 'FIXED', reservation_fee_amount: 5000, reservation_fee_deductible: true }, ...over });
const paged = (rows: Version[], page = 1, lastPage = 1) => answer<Version[]>(rows, { page, per_page: 25, total: rows.length, last_page: lastPage });

interface Sent { key: string | undefined; body: Put }

type Mode = Data<'/clinics/{clinicId}/service-modes'>[number];

/** A clinic manager, one location and one service mode. `current` is what the server holds; a test may change it. */
async function setup(page: Page, start = [policy()]) {
  const server = { current: start, puts: [] as Sent[], history: [] as Version[] };
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.route(LIST, (r) => {
    if (r.request().method() === 'GET') return r.fulfill(answer<Data<'/clinics/{clinicId}/booking-policies'>>(server.current));
    const put = { key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() as Put };
    server.puts.push(put);
    const { scope_type, scope_id, expected_version, ...settings } = put.body;
    const next = policy({ scope_type, scope_id, version: Number(expected_version) + 1, effective_from: '2026-12-21T02:00:00+00:00' }, settings);
    server.current = [...server.current.filter((p) => p.scope_id !== scope_id), next];
    server.history = [version({ scope_type, scope_id, version: next.version, effective_from: next.effective_from!, changed: Object.keys(settings) as Version['changed'], settings: next.settings, changed_by: '01a1ec01-0000-7000-8000-00000000a001' }), ...server.history];
    return r.fulfill(answer<Data<'/clinics/{clinicId}/booking-policies', 'put'>>(next));
  });
  await page.route(HISTORY, (r) => r.fulfill(paged(server.history)));
  return server;
}

async function open(page: Page) {
  await page.goto(PAGE);
  await expect(page.getByRole('heading', { name: 'Makati branch', level: 2 })).toBeVisible({ timeout: 60_000 });
}

const scope = (page: Page, name = 'Whole location') => page.getByRole('group', { name });
const edit = (page: Page) => page.getByRole('button', { name: 'Edit settings for Makati branch' }).click();
const form = (page: Page) => page.getByRole('form', { name: 'Booking settings for Makati branch' });
const save = (page: Page) => form(page).getByRole('button', { name: 'Save settings' }).click();
async function scan(page: Page) {
  await expectNoHorizontalScroll(page);
  // From the top: a control scrolled under the sticky header is measured by axe as crowded by the header's links.
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    // Buttons fade their background when the scheme changes; a colour measured halfway belongs to neither scheme.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished)));
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
}

test('the manager reaches it from the clinic, sees loading, then every location and service with nothing saved yet', async ({ page }) => {
  await setup(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(LIST, async (r) => { await held; await r.fallback(); });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await page.getByRole('link', { name: 'Booking settings' }).click({ timeout: 60_000 });
  await expect(page.getByText('Loading booking settings')).toBeVisible({ timeout: 60_000 });
  await scan(page);
  release();
  await expect(page.getByText(EFFECT)).toBeVisible();
  await expect(page.getByText('not used yet')).toBeVisible();
  await expect(page.getByText('After that, where nothing is set: no reservation fee, bookings are confirmed automatically, and patients can pay at the clinic or online.')).toBeVisible();
  await expect(scope(page)).toContainText('Never saved');
  await expect(scope(page)).toContainText('Not set (standard)');
  await expect(scope(page, 'Dr. Ana Reyes · Consultation')).toContainText('Same as the location');
  await expect(page.getByText('not listed')).toHaveCount(0);
  await expect(page.getByText('Nothing has been saved yet.')).toBeVisible();
  await scan(page);
});

test('saving sends centavos and basis points with a key, keeps focus, and the history says who changed what', async ({ page }) => {
  const server = await setup(page);
  await open(page);
  await edit(page);
  await expect(form(page).getByLabel('Booking confirmation')).toBeFocused();
  await form(page).getByLabel('Booking confirmation').selectOption('MANUAL');
  await form(page).getByLabel('Pay at the clinic').selectOption('true');
  await form(page).getByLabel('Card').check();
  await form(page).getByLabel('Cash').check();
  await form(page).getByLabel('When the patient cancels').selectOption('NON_REFUNDABLE');
  // Hours cannot be set yet, so a deadline is not offered.
  await expect(form(page).getByLabel('When the patient cancels').locator('option[value="DEADLINE"]')).toHaveCount(0);
  await form(page).getByLabel('Reservation fee').selectOption('FIXED');
  await form(page).getByLabel('Fee amount (PHP)').fill('1,250.50');
  await expect(form(page).getByText('never an extra charge')).toBeVisible();
  await form(page).getByLabel('Follow-up visits').selectOption('REDUCED');
  await form(page).getByLabel('A follow-up pays (% of the reservation fee)').fill('12.5');
  await form(page).getByLabel('This applies when the new booking is for').selectOption('FOLLOW_UP_SERVICES');
  await form(page).getByLabel('The earlier visit was with').selectOption('DOCTOR');
  await form(page).getByLabel('Within how many days (optional)').fill('30');
  await scan(page);
  await save(page);
  await expect(scope(page).getByText('Settings saved.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit settings for Makati branch' })).toBeFocused();
  expect(server.puts).toHaveLength(1);
  expect(server.puts[0].key).toMatch(/^[0-9a-f-]{36}$/i);
  expect(server.puts[0].body).toEqual({
    scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, expected_version: 0, approval_mode: 'MANUAL', pay_at_clinic: true, desk_methods: ['CASH', 'CARD'],
    cancellation_rule: 'NON_REFUNDABLE', reservation_fee_type: 'FIXED', reservation_fee_amount: 125050, reservation_fee_deductible: true,
    followup_rule: 'REDUCED', followup_basis_points: 1250, followup_applies_to: 'FOLLOW_UP_SERVICES', followup_scope: 'DOCTOR', followup_window_days: 30,
  });
  await expect(scope(page)).toContainText('₱1,250.50, part of the consultation fee');
  await expect(scope(page)).toContainText('Pays 12.5% of the reservation fee, for follow-up services, if the patient had a visit with the same doctor, within 30 days');
  const history = page.getByRole('list', { name: 'Changes' });
  await expect(history).toContainText('Makati branch');
  await expect(history).toContainText('You');
  await expect(history).toContainText('The clinic approves each booking');
  await scan(page);
});

test('a service has its own settings, sent for that service', async ({ page }) => {
  const server = await setup(page);
  await open(page);
  await page.getByRole('button', { name: 'Edit settings for Dr. Ana Reyes · Consultation at Makati branch' }).click();
  const service = page.getByRole('form', { name: 'Booking settings for Dr. Ana Reyes · Consultation at Makati branch' });
  await service.getByLabel('Reservation fee').selectOption('PERCENT');
  await service.getByLabel('Fee (% of the consultation fee)').fill('20');
  await service.getByRole('button', { name: 'Save settings' }).click();
  await expect(scope(page, 'Dr. Ana Reyes · Consultation')).toContainText('20% of the consultation fee');
  expect(server.puts[0].body).toEqual({ scope_type: 'SERVICE_MODE', scope_id: 'mode1', expected_version: 0, reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 2000, reservation_fee_deductible: true });
});

test('wrong amounts are said at the field and nothing is sent; the server’s refusal is shown at its field', async ({ page }) => {
  const server = await setup(page);
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('FIXED');
  await form(page).getByLabel('Fee amount (PHP)').fill('50,00');
  await form(page).getByLabel('Follow-up visits').selectOption('WAIVED');
  await save(page);
  const amount = form(page).getByLabel('Fee amount (PHP)');
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toBeFocused();
  await expect(form(page).getByText('Choose which bookings this applies to.')).toBeVisible();
  await expect(form(page).getByText('Choose where the earlier visit was.')).toBeVisible();
  expect(server.puts).toHaveLength(0);
  await scan(page);
  await page.route(LIST, (r) => (r.request().method() === 'PUT' ? r.fulfill(refuse(422, 'VALIDATION_FAILED', 'Validation failed', { reservation_fee_amount: ['The reservation fee amount is too high.'] })) : r.fallback()));
  await amount.fill('10');
  await form(page).getByLabel('Follow-up visits').selectOption('');
  await save(page);
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toBeFocused();
  await expect(form(page).getByText('MediConnect did not accept this value.')).toBeVisible();
  await expect(form(page).getByRole('alert').filter({ hasText: 'MediConnect did not accept these settings.' })).toBeVisible();
  // The server's words name internal fields and count in centavos.
  await expect(page.getByText('The reservation fee amount is too high.')).toHaveCount(0);
});

test('a refused save is said in plain words, at the field where there is one', async ({ page }) => {
  await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  let errors: Record<string, string[]> = { reservation_fee_basis_points: ['The reservation fee basis points field must not be greater than 10000.'] };
  await page.route(LIST, (r) => (r.request().method() === 'PUT' ? r.fulfill(refuse(422, 'VALIDATION_FAILED', 'Validation failed', errors)) : r.fallback()));
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('PERCENT');
  const percent = form(page).getByLabel('Fee (% of the consultation fee)');
  await percent.fill('10');
  await save(page);
  await expect(percent).toHaveAttribute('aria-invalid', 'true');
  await expect(percent).toBeFocused();
  await expect(form(page).getByText('MediConnect did not accept this value.')).toBeVisible();
  await expect(page.getByText('basis points')).toHaveCount(0);

  errors = { expected_version: ['The expected version field must be an integer.'] };
  await save(page);
  await expect(form(page).getByRole('alert')).toHaveText('MediConnect did not accept these settings.');
  await expect(page.getByText('expected version')).toHaveCount(0);

  // This one is written for people, so it is shown.
  errors = { scope_id: ['This cannot be saved yet because a temporary change with an end date was set up outside this screen.'] };
  await save(page);
  await expect(form(page).getByRole('alert')).toHaveText('This cannot be saved yet because a temporary change with an end date was set up outside this screen.');
});

test('someone else saved first: what changed is shown, the edits stay, and saving again names the new version', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  let conflict = true;
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT' || !conflict) return r.fallback();
    conflict = false;
    server.current = [saved({ approval_mode: 'MANUAL', pay_at_clinic: false }, 2)];
    return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'These settings were changed by someone else (now version 2). Reload them and try again.'));
  });
  await open(page);
  await expect(page.getByText('Nothing has been saved yet.')).toBeVisible();
  server.history = [version({ version: 2, changed_by: null, changed: ['pay_at_clinic'], settings: { ...none, pay_at_clinic: false } })];
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('NONE');
  await save(page);
  await expect(page.getByRole('list', { name: 'Changes' })).toContainText('MediConnect');
  await expect(page.getByText('These settings were saved somewhere else while you were editing', { exact: false })).toBeVisible();
  await expect(page.getByText('Someone else')).toHaveCount(0);
  const changes = page.getByRole('list', { name: 'Changed since you started editing' });
  await expect(changes).toContainText('Booking confirmation: now “The clinic approves each booking” (was “Confirmed automatically”).');
  await expect(changes).toContainText('Pay at the clinic');
  await expect(form(page).getByLabel('Reservation fee')).toHaveValue('NONE');
  await expect(form(page).getByLabel('Booking confirmation')).toHaveValue('MANUAL');
  await scan(page);
  await save(page);
  await expect(scope(page).getByText('Settings saved.')).toBeVisible();
  expect(server.puts.at(-1)?.body).toEqual({ scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, expected_version: 2, approval_mode: 'MANUAL', pay_at_clinic: false, reservation_fee_type: 'NONE' });
});

test('after a conflict the person can drop their edits and see what is saved', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    server.current = [saved({ approval_mode: 'MANUAL' }, 2)];
    return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Booking confirmation').selectOption('');
  await save(page);
  await expect(page.getByText('You changed this too; the form shows yours.')).toBeVisible();
  await page.getByRole('button', { name: 'Drop my changes and show the saved settings' }).click();
  await expect(form(page).getByLabel('Booking confirmation')).toHaveValue('MANUAL');
  await expect(form(page).getByLabel('Booking confirmation')).toBeFocused();
  await expect(page.getByRole('list', { name: 'Changed since you started editing' })).toHaveCount(0);
});

test('a conflict whose saved settings cannot be read keeps the edits and can be read again', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  // The first read after the refused save fails.
  let failNext = false;
  await page.route(LIST, (r) => {
    if (r.request().method() === 'PUT') {
      server.current = [saved({ approval_mode: 'MANUAL' }, 2)];
      failNext = true;
      return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
    }
    if (!failNext) return r.fallback();
    failNext = false;
    return r.fulfill(refuse(500, 'SERVER_ERROR', 'Server Error'));
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('NONE');
  await save(page);
  await expect(page.getByText('We could not read the saved settings.', { exact: false })).toBeVisible();
  await expect(form(page).getByLabel('Reservation fee')).toHaveValue('NONE');
  await scan(page);
  await page.getByRole('button', { name: 'Read the saved settings' }).click();
  await expect(page.getByRole('list', { name: 'Changed since you started editing' })).toContainText('Booking confirmation');
  await expect(form(page).getByLabel('Reservation fee')).toHaveValue('NONE');
});

test('the fields are locked while the newer settings are being read, so nothing typed is lost; Cancel stays usable', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let holdNext = false;
  await page.route(LIST, async (r) => {
    if (r.request().method() === 'PUT') {
      server.current = [saved({ approval_mode: 'MANUAL' }, 2)];
      holdNext = true;
      return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
    }
    if (holdNext) {
      holdNext = false;
      await held;
    }
    return r.fallback();
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('FIXED');
  await form(page).getByLabel('Fee amount (PHP)').fill('200');
  await save(page);
  await expect(page.getByText('Reading the saved settings', { exact: false })).toBeVisible();
  for (const label of ['Booking confirmation', 'Pay at the clinic', 'Cash', 'When the patient cancels', 'Reservation fee', 'Fee amount (PHP)', 'Follow-up visits']) {
    await expect(form(page).getByLabel(label, { exact: true })).toBeDisabled();
  }
  await expect(form(page).getByRole('button', { name: 'Save settings' })).toBeDisabled();
  await expect(form(page).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  await scan(page);
  release();
  await expect(page.getByRole('list', { name: 'Changed since you started editing' })).toContainText('Booking confirmation');
  await expect(form(page).getByLabel('Fee amount (PHP)')).toBeEnabled();
  await expect(form(page).getByLabel('Fee amount (PHP)')).toHaveValue('200');
  await expect(form(page).getByRole('button', { name: 'Save settings' })).toBeEnabled();
});

test('cancelling while the newer settings are being read leaves the form closed', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let holdNext = false;
  await page.route(LIST, async (r) => {
    if (r.request().method() === 'PUT') {
      server.current = [saved({ approval_mode: 'MANUAL' }, 2)];
      holdNext = true;
      return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
    }
    if (holdNext) {
      holdNext = false;
      await held;
    }
    return r.fallback();
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('NONE');
  await save(page);
  await expect(page.getByText('Reading the saved settings', { exact: false })).toBeVisible();
  await form(page).getByRole('button', { name: 'Cancel' }).click();
  const read = page.waitForResponse(LIST);
  release();
  await read;
  await expect(page.getByRole('button', { name: 'Edit settings for Makati branch' })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(form(page)).toHaveCount(0);
});

test('no answer to a save: nothing is called saved, the fields are locked, and trying again repeats the same key', async ({ page }) => {
  const server = await setup(page);
  const keys: (string | undefined)[] = [];
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    keys.push(r.request().headers()['idempotency-key']);
    return keys.length === 1 ? r.abort() : r.fallback();
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Booking confirmation').selectOption('MANUAL');
  await save(page);
  await expect(page.getByText('We do not know if this went through.', { exact: false })).toBeVisible();
  await expect(page.getByText('Settings saved.')).toHaveCount(0);
  await expect(form(page).getByLabel('Booking confirmation')).toBeDisabled();
  await scan(page);
  await form(page).getByRole('button', { name: 'Try again' }).click();
  await expect(scope(page).getByText('Settings saved.')).toBeVisible();
  expect(keys[1]).toBe(keys[0]);
  expect(server.puts).toHaveLength(1);
});

test('closing after no answer reads what is saved', async ({ page }) => {
  const server = await setup(page);
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    // It was saved, but the answer is lost.
    server.current = [saved({ approval_mode: 'MANUAL' }, 1)];
    return r.abort();
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Booking confirmation').selectOption('MANUAL');
  await save(page);
  await form(page).getByRole('button', { name: 'Close and check' }).click();
  await expect(scope(page).getByText('These are the settings saved now.', { exact: false })).toBeVisible();
  await expect(scope(page)).toContainText('The clinic approves each booking');
  await scan(page);
});

test('each rule says what a manager would otherwise get wrong, only when it applies', async ({ page }) => {
  await setup(page);
  await open(page);
  await edit(page);
  const kept = form(page).getByText('Only the reservation fee can be kept. Everything is returned while a request waits for your answer, or when your clinic changed the time.');
  const missed = form(page).getByText('A missed visit still keeps the reservation fee.');
  const online = form(page).getByText('The reservation fee is always paid online. If patients can pay at the clinic, only the rest is paid there.');
  const hmo = form(page).getByText('HMO visits have no reservation fee.');

  // Not set at a location means the platform's deadline, so the fee can be kept.
  await expect(kept).toBeVisible();
  await expect(missed).toHaveCount(0);
  await form(page).getByLabel('When the patient cancels').selectOption('FREE');
  await expect(kept).toHaveCount(0);
  await expect(missed).toBeVisible();
  await form(page).getByLabel('When the patient cancels').selectOption('NON_REFUNDABLE');
  await expect(kept).toBeVisible();

  await form(page).getByLabel('Pay at the clinic').selectOption('true');
  await expect(online).toHaveCount(0);
  await expect(hmo).toHaveCount(0);
  await form(page).getByLabel('Reservation fee').selectOption('PERCENT');
  await expect(online).toBeVisible();
  await expect(hmo).toBeVisible();
  // Not set means patients can pay at the clinic too.
  await form(page).getByLabel('Pay at the clinic').selectOption('');
  await expect(online).toBeVisible();
  await form(page).getByLabel('Pay at the clinic').selectOption('false');
  await expect(online).toHaveCount(0);
  await expect(hmo).toBeVisible();
  await form(page).getByLabel('Reservation fee').selectOption('NONE');
  await expect(hmo).toHaveCount(0);

  await form(page).getByLabel('Follow-up visits').selectOption('WAIVED');
  await expect(form(page).getByLabel('Within how many days (optional)')).toHaveAccessibleDescription('Counts completed appointments only, not walk-ins. Leave empty and the reduction has no end date.');
  await scan(page);
});

test('on the narrowest phone (320 px) the open form neither scrolls sideways nor sticks out of its card', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await setup(page);
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('PERCENT');
  await form(page).getByLabel('Follow-up visits').selectOption('REDUCED');
  await expectNoHorizontalScroll(page);
  const outside = await form(page).evaluate((el) => {
    const card = el.closest('.card')!;
    const edge = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
    return [...el.querySelectorAll('input, select, fieldset, button')].filter((f) => f.getBoundingClientRect().right > edge + 0.5).length;
  });
  expect(outside).toBe(0);
  expect(await axeViolations(page)).toEqual([]);
});

const EXTRA = { reservation_fee_type: 'FIXED', reservation_fee_amount: 5000, reservation_fee_deductible: false };
const REFUSED = 'These settings cannot be edited here: MediConnect set up this reservation fee as an extra charge, and saving here would make it part of the consultation fee. Ask MediConnect to change them.';

test('a fee set up by hand as an extra charge is described as one, and cannot be edited here', async ({ page }) => {
  await setup(page, [saved(EXTRA, 1)]);
  await open(page);
  await expect(scope(page)).toContainText('₱50.00, an extra charge set up by MediConnect');
  await expect(scope(page)).toContainText(REFUSED);
  await expect(page.getByRole('button', { name: 'Edit settings for Makati branch' })).toHaveCount(0);
  // Another scope is not affected.
  await expect(page.getByRole('button', { name: 'Edit settings for Dr. Ana Reyes · Consultation at Makati branch' })).toBeVisible();
  await scan(page);
});

test('an extra charge saved while the form is open closes it, so it cannot be saved over', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    server.current = [saved(EXTRA, 2)];
    return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Booking confirmation').selectOption('MANUAL');
  await save(page);
  await expect(scope(page)).toContainText('your changes were not saved');
  await expect(scope(page)).toContainText(REFUSED);
  await expect(form(page)).toHaveCount(0);
  await scan(page);
});

test('desk methods say when they are not used, services not set up for booking are mentioned, and a version with other changes is not empty', async ({ page }) => {
  await setup(page);
  const mode = (id: string | null, name: string): Mode => ({ doctor_service_id: name, doctor_profile_id: 'dp1', service_name: name, consultation_type: 'IN_PERSON', clinic_location_id: LOCATION, location_name: 'Makati branch', service_mode: id ? 'APPOINTMENT' : null, service_mode_id: id, effective_from: null });
  let modes = [mode('mode1', 'Consultation'), mode(null, 'Check-up')];
  await page.route(/\/api\/v1\/clinics\/[^/]+\/service-modes$/, (r) => r.fulfill(answer<Mode[]>(modes)));
  await page.route(HISTORY, (r) => r.fulfill(paged([version({ changed: [] })])));
  await open(page);
  await expect(page.getByText('Services that are not set up for booking yet are not listed.')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Changes' })).toContainText('Other settings changed');
  await edit(page);
  const unused = form(page).getByText('Not used where patients pay online.');
  await expect(unused).toHaveCount(0);
  await form(page).getByLabel('Pay at the clinic').selectOption('false');
  await expect(unused).toBeVisible();
  await scan(page);

  modes = [mode(null, 'Check-up')];
  await page.reload();
  await expect(page.getByText('No doctor’s service here is set up for booking yet, so there is nothing to set per service.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('not listed')).toHaveCount(0);
});

test('a deadline that was already set is shown and can be kept, not made', async ({ page }) => {
  const server = await setup(page, [saved({ cancellation_rule: 'DEADLINE', free_cancellation_hours: 24 }, 1)]);
  await open(page);
  await expect(scope(page)).toContainText('Free until 24 hours before the visit');
  await edit(page);
  await expect(form(page).getByLabel('When the patient cancels')).toHaveValue('DEADLINE');
  await expect(form(page).getByText('The number of hours cannot be changed here.', { exact: false })).toBeVisible();
  await expect(form(page).getByText('Only the reservation fee can be kept.', { exact: false })).toBeVisible();
  await form(page).getByLabel('Booking confirmation').selectOption('AUTO');
  await save(page);
  await expect(scope(page).getByText('Settings saved.')).toBeVisible();
  expect(server.puts[0].body).toMatchObject({ cancellation_rule: 'DEADLINE' });
  expect(server.puts[0].body).not.toHaveProperty('free_cancellation_hours');
});

test('a location-limited manager sees only the locations the server answers with', async ({ page }) => {
  await setup(page);
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, async (r) => {
    type Management = Data<'/clinics/{clinicId}/management'>;
    const data = (id: string, name: string): Management['locations'][number] => ({
      id, name, address_line1: '1 Test St', address_line2: null, barangay: null, city: 'Makati', province: null, postal_code: null, latitude: null, longitude: null,
      timezone: 'Asia/Manila', phone: null, hospital_name: null, status: 'ACTIVE', operating_hours: [], services: [],
    });
    await r.fulfill(answer<Management>({
      id: CLINIC_ID, name: 'Santos Family Clinic', slug: 'santos-family-clinic', description: null, status: 'ACTIVE', organization: { id: 'o1', name: 'Santos Medical Group', legal_name: null, organization_type: 'CLINIC_GROUP' },
      locations: [data(LOCATION, 'Makati branch'), data('other', 'Cebu branch')], holidays: [], members: [], abilities: { update: true, manage_hours: true, manage_staff: true, manage_doctors: true },
    }));
  });
  await open(page);
  await expect(page.getByText('Cebu branch')).toHaveCount(0);
});

test('history is paged and names people, the platform and services no longer offered', async ({ page }) => {
  await setup(page, [saved({ approval_mode: 'MANUAL' }, 1)]);
  await page.route(HISTORY, (r) => {
    const at = Number(new URL(r.request().url()).searchParams.get('page') ?? 1);
    return r.fulfill(at === 1
      ? answer<Version[]>([version(), version({ version: 2, changed_by: null, scope_type: 'SERVICE_MODE', scope_id: 'gone' }), version({ version: 3, changed_by: 'nobody-known' })], { page: 1, per_page: 25, total: 4, last_page: 2 })
      : answer<Version[]>([version({ version: 4, changed: ['followup_rule'], settings: { ...none, followup_rule: 'STANDARD' } })], { page: 2, per_page: 25, total: 4, last_page: 2 }));
  });
  await open(page);
  const history = page.getByRole('list', { name: 'Changes' });
  await expect(history).toContainText('Cora Reyes');
  await expect(history).toContainText('MediConnect');
  await expect(history).toContainText('Someone not on your staff list');
  await expect(history).toContainText('A service that is no longer offered (Makati branch)');
  await expect(history).toContainText('₱50.00, part of the consultation fee');
  await scan(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(history).toContainText('Same reservation fee as any visit');
});

test('a failed history does not hide the settings, and can be tried again', async ({ page }) => {
  await setup(page);
  let fail = true;
  await page.route(HISTORY, (r) => (fail ? r.fulfill(refuse(500, 'SERVER_ERROR', 'Server Error')) : r.fallback()));
  await open(page);
  await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
  await expect(scope(page)).toBeVisible();
  await scan(page);
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Nothing has been saved yet.')).toBeVisible();
});

for (const [status, code, shown] of [
  [403, 'FORBIDDEN', 'You do not have access to the booking settings of this clinic.'],
  [404, 'NOT_FOUND', 'Clinic not found.'],
] as const) {
  test(`${status} is explained and offers no retry`, async ({ page }) => {
    await setup(page);
    await page.route(LIST, (r) => r.fulfill(refuse(status, code, 'Refused.')));
    await page.goto(PAGE);
    await expect(page.getByText(shown)).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await scan(page);
  });
}

test('a failed load can be tried again', async ({ page }) => {
  await setup(page);
  let fail = true;
  await page.route(LIST, (r) => (fail ? r.fulfill(refuse(500, 'SERVER_ERROR', 'Server Error')) : r.fallback()));
  await page.goto(PAGE);
  await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible({ timeout: 60_000 });
  await scan(page);
  fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(EFFECT)).toBeVisible();
});

test('a clinic without a manager role gets no link', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  await page.goto(`/clinics/${CLINIC_ID}`);
  await expect(page.getByRole('heading', { name: 'Santos Family Clinic', level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Booking settings' })).toHaveCount(0);
});

const STANDARD_DEADLINE = 'If not set, the standard deadline applies: the reservation fee is returned until a deadline before the visit, and kept after that.';
const NO_SHOW = 'If the patient does not come, the reservation fee is kept, whichever rule is chosen here. MediConnect’s own rules can return part of it. Nothing is kept if the visit needed a new time because the clinic or doctor changed their schedule.';
const SERVICE = 'Dr. Ana Reyes · Consultation';

test('a location without a cancellation rule says the standard deadline applies; a service that inherits does not; the no-show rule is always said', async ({ page }) => {
  await setup(page);
  await open(page);
  await expect(scope(page).getByText(STANDARD_DEADLINE)).toBeVisible();
  await expect(scope(page).getByText(NO_SHOW)).toBeVisible();
  await expect(scope(page, SERVICE).getByText(NO_SHOW)).toBeVisible();
  await expect(scope(page, SERVICE).getByText('standard deadline')).toHaveCount(0);
  await scan(page);

  await edit(page);
  const rule = form(page).getByLabel('When the patient cancels');
  await expect(form(page).getByText(STANDARD_DEADLINE)).toBeVisible();
  await expect(form(page).getByText(NO_SHOW)).toBeVisible();
  for (const value of ['FREE', 'NON_REFUNDABLE']) {
    await rule.selectOption(value);
    await expect(form(page).getByText(STANDARD_DEADLINE)).toHaveCount(0);
    await expect(form(page).getByText(NO_SHOW)).toBeVisible();
  }
  await rule.selectOption('FREE');
  await save(page);
  await expect(scope(page).getByText('Settings saved.')).toBeVisible();
  await expect(scope(page).getByText(NO_SHOW)).toBeVisible();
  await expect(scope(page).getByText('standard deadline')).toHaveCount(0);

  await page.getByRole('button', { name: `Edit settings for ${SERVICE} at Makati branch` }).click();
  const service = page.getByRole('form', { name: `Booking settings for ${SERVICE} at Makati branch` });
  await expect(service.getByLabel('When the patient cancels')).toHaveValue('');
  await expect(service.getByText(NO_SHOW)).toBeVisible();
  await expect(service.getByText('standard deadline')).toHaveCount(0);
  await scan(page);
});

test('each cancellation rule says what the server does, on the form and once saved', async ({ page }) => {
  await setup(page);
  await open(page);
  const other = 'Other money paid online is returned, and everything is returned when the clinic or doctor cancels.';
  // A location that left the rule unset has the deadline; a service that left it follows the location, so nothing is claimed.
  await expect(scope(page).getByText(other)).toBeVisible();
  await expect(scope(page, SERVICE).getByText(other)).toHaveCount(0);

  await edit(page);
  const rule = form(page).getByLabel('When the patient cancels');
  const effects = {
    FREE: 'Nothing is kept if the patient cancels.',
    NON_REFUNDABLE: 'The reservation fee is kept whenever the patient cancels.',
  };
  await rule.selectOption('FREE');
  await expect(form(page).getByText(`${effects.FREE} Everything is returned when the clinic or doctor cancels.`)).toBeVisible();
  await expect(form(page).getByText('Other money paid online')).toHaveCount(0);
  await rule.selectOption('NON_REFUNDABLE');
  await expect(form(page).getByText(`${effects.NON_REFUNDABLE} ${other}`)).toBeVisible();
  await page.setViewportSize({ width: 320, height: 720 });
  await scan(page);
  await save(page);
  await expect(scope(page).getByText(`${effects.NON_REFUNDABLE} ${other}`)).toBeVisible();
  await expect(scope(page).getByText('Only the reservation fee can be kept.', { exact: false })).toBeVisible();
});

test('a saved deadline rule says the fee is kept after the deadline', async ({ page }) => {
  await setup(page, [saved({ cancellation_rule: 'DEADLINE', free_cancellation_hours: 24 }, 1)]);
  await open(page);
  const line = 'The reservation fee is kept after the deadline. Other money paid online is returned, and everything is returned when the clinic or doctor cancels.';
  await expect(scope(page).getByText(line)).toBeVisible();
  await edit(page);
  await expect(form(page).getByText(line)).toBeVisible();
  await scan(page);
});

test('a service with its own desk methods says when they count', async ({ page }) => {
  const own = policy({ scope_type: 'SERVICE_MODE', scope_id: 'mode1', version: 1, effective_from: '2026-12-20T02:00:00+00:00' }, { desk_methods: ['CASH'] });
  await setup(page, [saved({ pay_at_clinic: false }, 1), own]);
  const mode = { doctor_service_id: 's1', doctor_profile_id: 'dp1', service_name: 'Consultation', consultation_type: 'IN_PERSON', clinic_location_id: LOCATION, location_name: 'Makati branch', service_mode: 'APPOINTMENT', service_mode_id: 'mode1', effective_from: null } satisfies Mode;
  await page.route(/\/api\/v1\/clinics\/[^/]+\/service-modes$/, (r) => r.fulfill(answer<Mode[]>([mode])));
  await open(page);
  await expect(scope(page)).toContainText('Not set (standard), not used where patients pay online');
  await expect(scope(page, 'Consultation')).toContainText('Cash (only if patients can pay at the clinic)');
  await page.getByRole('button', { name: /^Edit settings for .* · Consultation at Makati branch$/ }).click();
  const service = page.getByRole('form', { name: /· Consultation at Makati branch$/ });
  await expect(service.getByText('Only used if patients can pay at the clinic.')).toBeVisible();
  await service.getByLabel('Cash').uncheck();
  await expect(service.getByText('Only used if patients can pay at the clinic.')).toHaveCount(0);
  await scan(page);
});

const conflictBox = (page: Page) => page.getByRole('group', { name: 'Saved somewhere else' });

test('after an ordinary 409 the keyboard goes to the conflict message', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  let failRead = false;
  await page.route(LIST, (r) => {
    if (r.request().method() === 'PUT') {
      server.current = [saved({ approval_mode: 'MANUAL' }, 2)];
      failRead = true;
      return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
    }
    if (!failRead) return r.fallback();
    failRead = false;
    return r.fulfill(refuse(500, 'SERVER_ERROR', 'Server Error'));
  });
  await open(page);
  await edit(page);
  await form(page).getByLabel('Reservation fee').selectOption('NONE');
  await form(page).getByRole('button', { name: 'Save settings' }).press('Enter');
  await expect(page.getByText('We could not read the saved settings.', { exact: false })).toBeVisible();
  await expect(conflictBox(page)).toBeFocused();
  // The pressed button goes away with the message it was in.
  await page.getByRole('button', { name: 'Read the saved settings' }).press('Enter');
  await expect(page.getByRole('list', { name: 'Changed since you started editing' })).toBeVisible();
  await expect(conflictBox(page)).toBeFocused();
  await scan(page);
});

test('when an extra charge closes the form, the keyboard stays with that location or service', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  await page.route(LIST, (r) => {
    if (r.request().method() !== 'PUT') return r.fallback();
    server.current = [saved(EXTRA, 2)];
    return r.fulfill(refuse(409, 'CONCURRENT_MODIFICATION', 'Changed.'));
  });
  await open(page);
  await edit(page);
  await form(page).getByRole('button', { name: 'Save settings' }).press('Enter');
  await expect(scope(page)).toContainText('your changes were not saved');
  await expect(scope(page)).toBeFocused();
});

const EXAMPLE = /\/api\/v1\/clinics\/[^/]+\/booking-policies\/example$/;
const php = (amount: number) => ({ amount, currency: 'PHP' });
/** Amounts no arithmetic on the sample fee gives, so what is shown can only be the server's. */
type Example = Data<'/clinics/{clinicId}/booking-policies/example', 'post'>;
const example = (over: Partial<Example> = {}): Example => ({
  scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, source: 'SAVED', settings_enabled: false,
  consultation_fee: php(65_000), reservation_fee: php(12_345), reservation_fee_reduction: php(0), reservation_fee_deductible: true, total_due: php(65_001),
  payment_options: [
    { choice: 'CLINIC', online_due: php(12_346), at_clinic_due: php(52_655) },
    { choice: 'FULL_ONLINE', online_due: php(65_001), at_clinic_due: php(0) },
  ],
  ...over,
});
const sampleForm = (page: Page) => page.getByRole('form', { name: 'Example amounts for Makati branch' });
const openExample = async (page: Page) => {
  await scope(page).getByText('Example amounts').click();
  return sampleForm(page);
};
const show = (page: Page) => sampleForm(page).getByRole('button', { name: 'Show example' }).click();

test('example amounts for the saved settings come from the server and are not presented as a promise', async ({ page }) => {
  const server = await setup(page, [saved({ reservation_fee_type: 'PERCENT', reservation_fee_basis_points: 1999, reservation_fee_deductible: true })]);
  const asked: unknown[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(EXAMPLE, async (r) => { asked.push(r.request().postDataJSON()); await held; await r.fulfill(answer<Example>(example())); });
  await open(page);
  const sample = await openExample(page);
  await sample.getByLabel('Sample consultation fee (PHP)').fill('50,00');
  await show(page);
  await expect(sample.getByText('Use a period for centavos')).toBeVisible();
  await sample.getByLabel('Sample consultation fee (PHP)').fill('650');
  await sample.getByLabel('Sample consultation fee (PHP)').press('Enter');
  await expect(sample.getByRole('button', { name: 'Show example' })).toHaveAttribute('aria-busy', 'true');
  release();

  const result = sample.getByRole('region', { name: 'Example' });
  await expect(result).toContainText('With the saved settings. These settings are not in force: bookings do not use them yet, so this is not what a patient pays today.');
  await expect(result).toContainText('₱123.45 (part of the consultation fee)');
  await expect(result).toContainText('₱650.01');
  await expect(result).toContainText('Pay everything at the clinic (not available to patients yet): ₱123.46 online, ₱526.55 at the clinic');
  await expect(result).toContainText('Pay everything online: ₱650.01 online, ₱0.00 at the clinic');
  await expect(result).toContainText('For now, bookings take full payment online only.');
  await expect(result).toContainText('This is an example, not a check that these settings can be saved.');
  expect(asked).toEqual([{ scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, consultation_fee: 65_000 }]);
  expect(server.puts).toEqual([]);
  await scan(page);

  // Another fee: the old amounts are not left beside it.
  await sample.getByLabel('Sample consultation fee (PHP)').fill('700');
  await expect(result).toHaveCount(0);
  await expect(sample.getByText('Something changed since the last example.')).toBeVisible();
});

test('example amounts for unsaved changes send the form, save nothing and go out of date with the form', async ({ page }) => {
  const server = await setup(page);
  const asked: unknown[] = [];
  await page.route(EXAMPLE, (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill(answer<Example>(example({ source: 'PROPOSED', settings_enabled: true, reservation_fee: php(0), reservation_fee_reduction: php(77), total_due: php(0), payment_options: [] })));
  });
  await open(page);
  await edit(page);
  await openExample(page);
  const fee = sampleForm(page).getByLabel('Sample consultation fee (PHP)');
  await form(page).getByLabel('Reservation fee').selectOption('FIXED');
  await fee.fill('650');
  await sampleForm(page).getByLabel('A returning patient who qualifies for the follow-up rule').check();
  await show(page);
  await expect(sampleForm(page).getByText('Fix the marked settings above')).toBeVisible();
  await expect(form(page).getByLabel('Fee amount (PHP)')).toBeFocused();
  expect(asked).toEqual([]);

  await form(page).getByLabel('Fee amount (PHP)').fill('200');
  await show(page);
  const result = sampleForm(page).getByRole('region', { name: 'Example' });
  // Put right: the field no longer says it is wrong.
  await expect(form(page).getByLabel('Fee amount (PHP)')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(result).toContainText('With your unsaved changes. MediConnect has switched clinic settings on for bookings.');
  await expect(result).toContainText('Taken off for a follow-up');
  await expect(result).toContainText('Nothing to pay.');
  expect(asked).toEqual([{
    scope_type: 'CLINIC_LOCATION', scope_id: LOCATION, consultation_fee: 65_000, follow_up: true,
    settings: { reservation_fee_type: 'FIXED', reservation_fee_amount: 20_000, reservation_fee_deductible: true },
  }]);
  await scan(page);

  await form(page).getByLabel('Fee amount (PHP)').fill('300');
  await expect(result).toHaveCount(0);
  expect(server.puts).toEqual([]);
});

test('a refused example says why and leaves the settings usable', async ({ page }) => {
  await setup(page);
  let status = 429;
  await page.route(EXAMPLE, (r) => r.fulfill(status === 429 ? refuse(429, 'RATE_LIMITED', 'Too many requests') : refuse(403, 'FORBIDDEN', 'You do not have access to this location.')));
  await open(page);
  await openExample(page);
  await sampleForm(page).getByLabel('Sample consultation fee (PHP)').fill('650');
  await show(page);
  await expect(sampleForm(page).getByRole('alert')).toContainText('Too many attempts.');
  status = 403;
  await show(page);
  await expect(sampleForm(page).getByRole('alert')).toContainText('You do not have permission to do this.');
  await expect(page.getByRole('button', { name: 'Edit settings for Makati branch' })).toBeEnabled();
  await scan(page);
});

test('a refused example marks the field the server names, and says nothing about its internal names', async ({ page }) => {
  await setup(page);
  let errors: Record<string, string[]> = { 'settings.reservation_fee_amount': ['The settings.reservation fee amount field must not be greater than 100000000.'] };
  await page.route(EXAMPLE, (r) => r.fulfill(refuse(422, 'VALIDATION_FAILED', 'Validation failed', errors)));
  await open(page);
  await edit(page);
  await openExample(page);
  await form(page).getByLabel('Reservation fee').selectOption('FIXED');
  const amount = form(page).getByLabel('Fee amount (PHP)');
  const sample = sampleForm(page).getByLabel('Sample consultation fee (PHP)');
  await amount.fill('200');
  await sample.fill('650');
  await show(page);
  await expect(amount).toHaveAttribute('aria-invalid', 'true');
  await expect(amount).toBeFocused();
  await expect(sampleForm(page).getByText('Fix the marked settings above')).toBeVisible();
  await expect(page.getByText('settings.reservation')).toHaveCount(0);
  await scan(page);

  errors = { consultation_fee: ['The consultation fee field must not be greater than 100000000.'] };
  await show(page);
  await expect(sample).toHaveAttribute('aria-invalid', 'true');
  await expect(sample).toBeFocused();
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await expect(sampleForm(page).getByText('MediConnect did not accept this fee.')).toBeVisible();
  await scan(page);

  errors = { 'settings.free_cancellation_hours': ['This setting is not supported.'] };
  await sample.fill('651');
  await show(page);
  await expect(sampleForm(page).getByRole('alert')).toHaveText('MediConnect did not accept these settings.');
});

test('a wrong sample fee takes the keyboard to it, and the amounts of a good one are announced', async ({ page }) => {
  await setup(page);
  await page.route(EXAMPLE, (r) => r.fulfill(answer<Example>(example())));
  await open(page);
  await openExample(page);
  const sample = sampleForm(page).getByLabel('Sample consultation fee (PHP)');
  await sample.fill('50,00');
  await sampleForm(page).getByRole('button', { name: 'Show example' }).press('Enter');
  await expect(sample).toBeFocused();
  // A live region that is there before the answer, so the amounts are read out when they arrive.
  const live = sampleForm(page).locator('[role="status"][data-testid="example-result"]');
  await expect(live).toHaveCount(1);
  await sample.fill('650');
  await show(page);
  await expect(live).toContainText('Total the patient pays');
});

/** A hand-made change that starts in 2027: the list shows what is in force now and names the later one in `planned`. */
async function planned(page: Page, nothingBefore = false) {
  const inForce = version({ version: 2, effective_from: '2026-12-20T02:00:00+00:00', changed: ['approval_mode'], settings: { ...none, approval_mode: 'MANUAL' } });
  const next = version({ version: 3, effective_from: '2027-01-05T00:00:00+00:00', changed_by: null, changed: ['approval_mode'], settings: { ...none, approval_mode: 'AUTO' } });
  const older = version({ version: 1, effective_from: '2026-12-01T02:00:00+00:00', changed: ['pay_at_clinic'] });
  const server = await setup(page, [policy(
    { version: 3, effective_from: nothingBefore ? null : inForce.effective_from, planned: { from: next.effective_from, settings: next.settings } },
    nothingBefore ? none : inForce.settings,
  )]);
  server.history = nothingBefore ? [next] : [next, inForce, older];
  // Before the planned start, whatever day the test runs.
  await page.clock.setFixedTime(new Date('2026-12-25T00:00:00Z'));
  return server;
}

test('a planned change is said to start later; what is in force now is shown, and it cannot be edited here', async ({ page }) => {
  await planned(page);
  await open(page);
  const block = scope(page);
  await expect(block.getByText('A change is planned. Starts Jan 5, 2027, 8:00 AM.')).toBeVisible();
  const now = block.getByRole('group', { name: 'In force now' });
  await expect(now).toContainText('The clinic approves each booking');
  await expect(now).not.toContainText('Confirmed automatically');
  await expect(block.getByRole('group', { name: 'Starts Jan 5, 2027, 8:00 AM' })).toContainText('Confirmed automatically');
  await expect(block).toContainText('Last saved Dec 20, 2026');
  await expect(block).not.toContainText('Last saved Jan 5, 2027');
  await expect(block).toContainText('These settings cannot be edited here while a change is planned: MediConnect set it up outside this screen. Ask MediConnect about it.');
  await expect(block.getByRole('button', { name: /^Edit settings/ })).toHaveCount(0);

  const rows = page.getByRole('list', { name: 'Changes' }).getByRole('listitem');
  await expect(rows.nth(0)).toContainText('Starts Jan 5, 2027, 8:00 AM');
  await expect(rows.nth(0)).not.toContainText('In force now');
  await expect(rows.nth(1)).toContainText('In force now');
  await expect(rows.nth(2)).not.toContainText('In force now');
  await page.setViewportSize({ width: 320, height: 640 });
  await scan(page);
});

test('a planned change with nothing before it shows nothing as in force', async ({ page }) => {
  await planned(page, true);
  await open(page);
  await expect(scope(page).getByRole('group', { name: 'In force now' })).toContainText('Not set (standard)');
  await expect(scope(page).getByRole('group', { name: 'In force now' })).not.toContainText('Confirmed automatically');
  await expect(scope(page)).toContainText('Nothing saved is in force yet');
});

test('a planned change is read from the list itself: the history is asked for once, for the history', async ({ page }) => {
  await planned(page);
  const asked: (string | null)[] = [];
  page.on('request', (r) => { if (HISTORY.test(r.url())) asked.push(new URL(r.url()).searchParams.get('per_page')); });
  await open(page);
  await expect(page.getByRole('list', { name: 'Changes' })).toBeVisible();
  expect(asked.filter((n) => n === '100')).toEqual([]);
});

test('an empty follow-up period is said to have no end date', async ({ page }) => {
  await setup(page, [saved({ followup_rule: 'WAIVED', followup_applies_to: 'ANY_SERVICE', followup_scope: 'DOCTOR' })]);
  await open(page);
  await expect(scope(page)).toContainText('with no end date');
});

test('after a save the history marks the new row as the one in force', async ({ page }) => {
  const server = await setup(page, [saved({ approval_mode: 'AUTO' }, 1)]);
  server.history = [version({ version: 1, settings: { ...none, approval_mode: 'AUTO' }, changed: ['approval_mode'] })];
  await open(page);
  const rows = page.getByRole('list', { name: 'Changes' }).getByRole('listitem');
  await expect(rows.first()).toContainText('In force now');
  server.history = [{ ...server.history[0], effective_until: '2026-12-21T02:00:00+00:00' }];
  await edit(page);
  await form(page).getByLabel('Booking confirmation').selectOption('MANUAL');
  await save(page);
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('In force now');
  await expect(rows.nth(1)).not.toContainText('In force now');
});
