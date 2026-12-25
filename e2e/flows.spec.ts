import { expect, test, type Page } from '@playwright/test';
import { axeViolations, DOCTOR_ID, expectNoHorizontalScroll, mockApi, users } from './helpers';
import { anAccount, type Data, type Nullable } from '../tests/contract';

async function showSetupKey(page: Page) {
  await page.getByLabel('Current password').fill('Correct-horse-42', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Show setup key' }).click();
}

test('sign in: wrong password, then password and authenticator code', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.goto('/sign-in');
  await page.getByLabel('Email or mobile number').fill('admin@example.test', { timeout: 60_000 });
  await page.getByLabel('Password').fill('wrong-password-1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('The credentials are incorrect.')).toBeVisible();

  await page.getByLabel('Password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();

  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('The code is incorrect or has expired.')).toBeVisible();

  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
});

test('MFA setup shows the key, confirms, then shows recovery codes once', async ({ page }) => {
  await mockApi(page, { session: 'mfaSetup' });
  await page.goto('/mfa/setup');
  await showSetupKey(page);
  await expect(page.getByLabel('Setup key')).toHaveText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP', { timeout: 60_000 });
  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')).toHaveCount(4);
  await page.getByRole('button', { name: 'I have saved them, continue' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible();
});

test('suspending asks for a reason, then a fresh authenticator code, then retries', async ({ page }) => {
  await mockApi(page, { stepUpFirst: true });
  await page.goto(`/users/${users[0].id}`);
  await page.getByLabel('Reason').fill('Reported abuse, ticket 123', { timeout: 60_000 });
  const attempts: string[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/suspend')) attempts.push(r.method()); });
  await page.getByRole('button', { name: 'Suspend account' }).click();

  const dialog = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('6-digit code').fill('123456');
  await dialog.getByRole('button', { name: 'Verify' }).click();

  await expect(page.getByText('The account was suspended and signed out everywhere.')).toBeVisible();
  await expect(page.getByText('Suspended', { exact: true })).toBeVisible();
  expect(attempts).toEqual(['POST', 'POST']); // refused once, retried after step-up
});

test('cancelling the step-up leaves the account unchanged', async ({ page }) => {
  await mockApi(page, { stepUpFirst: true });
  await page.goto(`/users/${users[0].id}`);
  await page.getByLabel('Reason').fill('Reported abuse, ticket 123', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Suspend account' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Verification cancelled. Nothing was changed.')).toBeVisible();
  await expect(page.getByText('Active', { exact: true })).toBeVisible();
});

test('an ADMIN sees no role editor (roles are SUPER_ADMIN only)', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/users/${users[0].id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Ana Santos' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Roles this account holds' })).toHaveCount(0);
});

test('users table filters send only known filters', async ({ page }) => {
  await mockApi(page);
  await page.goto('/users');
  await expect(page.getByRole('table')).toBeVisible({ timeout: 60_000 });
  await page.getByLabel('Search', { exact: true }).fill('ana');
  await page.getByLabel('Status').selectOption('SUSPENDED');
  const request = page.waitForRequest((r) => r.url().includes('/api/v1/admin/users?'));
  await page.getByRole('button', { name: 'Apply filters' }).click();
  const url = new URL((await request).url());
  expect(url.searchParams.get('filter[search]')).toBe('ana');
  expect(url.searchParams.get('filter[status]')).toBe('SUSPENDED');
  expect(url.searchParams.has('filter[role]')).toBe(false);
});

test('settings: invalid JSON is caught before sending; saving needs step-up', async ({ page }) => {
  await mockApi(page, { stepUpFirst: true });
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Edit booking.max_days_ahead' }).click({ timeout: 60_000 });
  await page.getByLabel('Value (JSON)').fill('sixty');
  await page.getByLabel('Reason').fill('Longer booking window');
  await page.getByRole('button', { name: 'Save setting' }).click();
  await expect(page.getByText(/Enter the value as JSON/)).toBeVisible();

  await page.getByLabel('Value (JSON)').fill('90');
  await page.getByRole('button', { name: 'Save setting' }).click();
  await page.getByRole('dialog').getByLabel('6-digit code').fill('123456');
  await page.getByRole('dialog').getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Saved booking.max_days_ahead.')).toBeVisible();
});

test('sign out returns to the sign-in page', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign out' }).click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/sign-in$/);
});

test('specialties: medical admins see pending entries, add one, and mark one reviewed', async ({ page }) => {
  await mockApi(page, { roles: ['MEDICAL_ADMIN'] });
  await page.goto('/specialties');
  await expect(page.getByText('1 seeded entry is waiting for medical review.', { exact: false })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Specialties' })).toHaveAttribute('aria-current', 'page');

  await page.getByLabel('Name', { exact: true }).fill('Sports Medicine');
  await page.getByLabel('Synonyms (comma-separated)').first().fill('sports doctor, sports physician');
  const create = page.waitForRequest((r) => r.url().endsWith('/api/v1/admin/specialties') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Add specialty' }).click();
  expect((await create).postDataJSON()).toEqual({ name: 'Sports Medicine', synonyms: ['sports doctor', 'sports physician'] });

  const review = page.waitForRequest((r) => r.method() === 'PATCH');
  await page.getByRole('button', { name: 'Mark reviewed: Cardiology' }).click();
  expect((await review).postDataJSON()).toEqual({ reviewed: true });
  await expect(page.getByText('Cardiology marked as reviewed.')).toBeVisible();
});

test('an ADMIN has no Specialties entry in the navigation', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Overview' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'Specialties' })).toHaveCount(0);
});

test('a clinic manager lands on their clinics, edits weekly hours and invites staff', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.goto('/');
  await expect(page).toHaveURL(/\/clinics$/, { timeout: 60_000 });
  await expect(page.getByText('The clinics you work at.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Santos Family Clinic' }).click();

  await expect(page.getByText('Mon 08:00–12:00, 13:00–17:00')).toBeVisible();
  await page.getByRole('button', { name: 'Edit hours for Makati branch' }).click();
  await page.getByRole('button', { name: 'Add hours' }).click();
  const rows = page.locator('.hours__row');
  await rows.nth(2).getByLabel('Day', { exact: true }).selectOption('6');
  await rows.nth(2).getByLabel('Opens', { exact: true }).fill('09:00');
  await rows.nth(2).getByLabel('Closes', { exact: true }).fill('12:00');
  const put = page.waitForRequest((r) => r.method() === 'PUT');
  await page.getByRole('button', { name: 'Save hours' }).click();
  expect(((await put).postDataJSON() as { hours: unknown[] }).hours).toEqual([
    { day_of_week: 1, opens_at: '08:00', closes_at: '12:00' },
    { day_of_week: 1, opens_at: '13:00', closes_at: '17:00' },
    { day_of_week: 6, opens_at: '09:00', closes_at: '12:00' },
  ]);
  await expect(page.getByText('Hours saved for Makati branch.')).toBeVisible();

  const staff = page.getByRole('region', { name: 'Staff', exact: true });
  await staff.getByLabel('Their email address').fill('dan.lim@example.test');
  await staff.getByLabel('Role', { exact: true }).selectOption('CLINIC_MANAGER');
  const post = page.waitForRequest((r) => r.url().endsWith('/members') && r.method() === 'POST');
  await staff.getByRole('button', { name: 'Invite staff member' }).click();
  expect((await post).postDataJSON()).toEqual({ email: 'dan.lim@example.test', member_role: 'CLINIC_MANAGER' });
  await expect(staff.getByText('Invitation saved.', { exact: false })).toBeVisible();
  await expect(staff.getByRole('list', { name: 'Waiting invitations' }).getByText('dan.lim@example.test')).toBeVisible();
  await expect(staff.getByRole('list', { name: 'Staff members' }).getByRole('listitem')).toHaveCount(1);
});

test('a clinic manager sees doctor schedules and records time off without cancelling bookings', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.goto('/clinics/01a1ec01-0000-7000-8000-00000000c001');
  await expect(page.getByText(/Monday 9:00 AM to 12:00 PM · Makati branch · Consultation · 20-minute slots, up to 8, break 10:30 AM to 10:45 AM/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Set by the doctor')).toBeVisible();
  await expect(page.getByText(/Booked appointments in this time are not cancelled/)).toBeVisible();

  await page.getByLabel('From (Philippine time)').fill('2026-12-01T09:00');
  await page.getByLabel('To (Philippine time)').fill('2026-12-01T12:00');
  const post = page.waitForRequest((r) => r.url().endsWith('/api/v1/schedule-exceptions') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await post).postDataJSON()).toEqual({
    doctor_profile_id: 'dp1', clinic_location_id: '01a1ec01-0000-7000-8000-00000000l001', exception_type: 'TEMPORARY_UNAVAILABILITY',
    starts_at: '2026-12-01T09:00:00+08:00', ends_at: '2026-12-01T12:00:00+08:00', reason: null,
  });
  await expect(page.getByText(/1 booked appointment falls in this time: kept and marked for rescheduling, not cancelled/)).toBeVisible();
});

test('clinic staff see the clinic read-only', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_STAFF'] });
  await page.goto('/clinics/01a1ec01-0000-7000-8000-00000000c001');
  await expect(page.getByText('You can view this clinic. Changes are made by its managers.')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: /Edit hours/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Invite staff member' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Waiting' })).toHaveCount(0);
});

test('an ADMIN adds a clinic with its organization and first location', async ({ page }) => {
  await mockApi(page);
  await page.goto('/clinics');
  await page.getByRole('button', { name: 'Add a clinic' }).click({ timeout: 60_000 });
  await page.getByLabel('Organization name').fill('Reyes Health');
  await page.getByLabel('Clinic name').fill('Reyes Clinic');
  await page.getByLabel('First location name').fill('Quezon City branch');
  await page.getByLabel('Street address').fill('5 Kalayaan Ave');
  await page.getByLabel('City').fill('Quezon City');
  const post = page.waitForRequest((r) => r.url().endsWith('/api/v1/admin/clinics') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Create clinic' }).click();
  expect((await post).postDataJSON()).toEqual({
    organization: { name: 'Reyes Health', organization_type: 'CLINIC_GROUP' },
    name: 'Reyes Clinic',
    location: { name: 'Quezon City branch', address_line1: '5 Kalayaan Ave', city: 'Quezon City', phone: null },
  });
});

test('a medical admin reviews a doctor: start, accept the PRC ID, then verify after a fresh code', async ({ page }) => {
  await mockApi(page, { roles: ['MEDICAL_ADMIN'], stepUpFirst: true });
  await page.goto(`/doctors/${DOCTOR_ID}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Dr. Ana Reyes' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Blocked: malware found')).toBeVisible();

  await expect(page.getByRole('button', { name: 'Get download link' }).nth(1)).toBeDisabled(); // quarantined
  await page.getByRole('button', { name: 'Get download link' }).first().click();
  await expect(page.getByRole('link', { name: 'Download PRC ID' })).toHaveAttribute('href', /signature=/);

  await page.getByRole('button', { name: 'Start review' }).click();
  await expect(page.getByText('Review started. Check each document, then decide.')).toBeVisible();
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText('Document accepted.')).toBeVisible();

  await page.getByLabel('Reason for the audit log').fill('Licence checked on the register');
  await page.getByRole('button', { name: 'Verify doctor' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('6-digit code').fill('123456');
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
  await expect(page.getByText('Verified. The doctor was notified.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Activate doctor' })).toBeVisible();
});

test('a clinic manager invites a doctor by licence number', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.goto('/clinics/01a1ec01-0000-7000-8000-00000000c001');
  await expect(page.getByText('Practising here')).toBeVisible({ timeout: 60_000 });

  await page.getByLabel("Doctor's PRC licence number").fill('9999999');
  await page.getByRole('button', { name: 'Invite doctor' }).click();
  await expect(page.getByText('No verified doctor on MediConnect has this licence number.')).toBeVisible();

  await page.getByLabel("Doctor's PRC licence number").fill('7654321');
  await page.getByRole('button', { name: 'Invite doctor' }).click();
  await expect(page.getByText('Invitation sent to Dr. Ben Cruz. MediConnect sends them a short notice by email, or by text message if their account has no email. They accept or decline it in the MediConnect app, under Account, Doctor profile, Your clinics.', { exact: true })).toBeVisible();
  await expect(page.getByText('A doctor joins only when they accept in the MediConnect app. An invitation stays open until they answer or you withdraw it; one they decline leaves this list.', { exact: true })).toBeVisible();
  await expect(page.getByText('Invitation sent', { exact: true })).toBeVisible();
});

test('a medical admin turns a zero-result query into a synonym', async ({ page }) => {
  await mockApi(page, { roles: ['MEDICAL_ADMIN'] });
  await page.goto('/search');
  await expect(page.getByText('“kardyolohista”')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('18 / 64 / 120 ms')).toBeVisible();

  const request = page.waitForRequest((r) => r.url().endsWith('/admin/search/synonyms') && r.method() === 'POST');
  await page.getByLabel('Same meaning as "kardyolohista"').fill('cardiology, cardiologist');
  await page.getByRole('button', { name: 'Add synonym' }).click();
  expect((await request).postDataJSON()).toMatchObject({ synonyms: ['kardyolohista', 'cardiology', 'cardiologist'], zero_result_id: 'zr1' });
  await expect(page.getByText('Synonym added for "kardyolohista".', { exact: false })).toBeVisible();
  await expect(page.getByText('Nothing waiting.', { exact: false })).toBeVisible();
});

test('sign-in waits for the first session check, so its late answer cannot replace the CSRF session (D-2)', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let checks = 0;
  await page.route(/\/api\/v1\/auth\/me$/, async (route) => {
    checks++;
    await held;
    await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ success: false, code: 'UNAUTHENTICATED', message: 'Unauthenticated.', errors: {} }) });
  });
  await page.goto('/sign-in');
  const button = page.getByRole('button', { name: 'Sign in' });
  await expect(button).toBeDisabled();
  release();
  await expect(button).toBeEnabled();
  expect(checks).toBe(1);
});

test('a sign-in check that hangs is aborted: Sign in is enabled and the page says why (gate m-4)', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.route(/\/api\/v1\/auth\/me$/, () => {}); // never answered
  const aborted = page.waitForEvent('requestfailed', { predicate: (r) => r.url().endsWith('/auth/me'), timeout: 90_000 });
  await page.goto('/sign-in');
  await expect(page.getByText('Checking your sign-in…')).toBeVisible({ timeout: 60_000 });
  const button = page.getByRole('button', { name: 'Sign in' });
  await expect(button).toBeDisabled();
  await expect(button).toBeEnabled({ timeout: 20_000 });
  await aborted; // aborted, not just ignored: a late answer could still replace the session
  await expect(page.getByText('We could not check your sign-in.', { exact: false })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

for (const failure of ['a server error', 'no network']) {
  test(`a sign-in check that ends in ${failure} enables Sign in and says so`, async ({ page }) => {
    await mockApi(page, { session: 'signedOut' });
    await page.route(/\/api\/v1\/auth\/me$/, (r) => failure === 'no network' ? r.abort() : r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false, code: 'SERVER_ERROR', message: 'x', errors: {} }) }));
    await page.goto('/sign-in');
    await expect(page.getByText('We could not check your sign-in.', { exact: false })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });
}

test('recovery codes go when somebody else signs in, and the page says how to get new ones', async ({ page }) => {
  await mockApi(page, { session: 'mfaSetup' });
  await page.goto('/mfa/setup');
  await showSetupKey(page);
  await page.getByLabel('6-digit code').fill('123456', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText('ask a Super Admin to reset two-step sign-in')).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);

  // Another person in this browser, with no message between the windows: the next focus check finds them.
  await page.route('**/api/v1/auth/me', (r) => r.fulfill({ status: 200, json: { success: true, data: anAccount({ id: '01a1ec01-0000-7000-8000-00000000b0ff', email: 'other@example.test', roles: ['ADMIN'] }) satisfies Data<'/auth/me'>, meta: {} } }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Recovery codes were closed before anyone confirmed')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recovery codes' })).toHaveCount(0);
  // The console opens for the other account: scan the page only once it has arrived, not in the middle of the move.
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveTitle(/MediConnect/);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('settings: a long setting name wraps, so Edit stays inside its card at 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await mockApi(page);
  const key = 'appointments.pending_payment_expiry_minutes_override';
  await page.route(/\/api\/v1\/admin\/settings$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [{ key, value: 'a_very_long_setting_value_without_any_space_in_it', updated_by: null, updated_at: null }] satisfies Nullable<Data<'/admin/settings'>[number], 'updated_by'>[], meta: {}, message: null }) }));
  await page.goto('/settings');
  const edit = page.getByRole('button', { name: `Edit ${key}` });
  await expect(edit).toBeVisible({ timeout: 60_000 });
  const past = await edit.evaluate((el) => {
    const card = el.closest('.card')!;
    return el.getBoundingClientRect().right - (card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight));
  });
  expect(past).toBeLessThanOrEqual(0.5);
  await expectNoHorizontalScroll(page);
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme });
    // Buttons fade their background when the scheme changes; a colour measured halfway belongs to neither scheme.
    await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((x) => x instanceof CSSTransition).map((x) => x.finished)));
    expect(await axeViolations(page), colorScheme).toEqual([]);
  }
});
