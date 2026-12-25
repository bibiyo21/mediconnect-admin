import { expect, test, type Page, type Route } from '@playwright/test';
import { admin, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data, type Part, type Schema } from '../tests/contract';

const answer = (status: number, body: unknown) => (r: Route) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const refuse = (status: number, code = 'SERVER_ERROR') => answer(status, { success: false, message: 'Refused.', errors: {}, code, request_id: null });
const account = (extra: Partial<Schema<'AccountResource'>>) => answer(200, { success: true, data: { ...admin, ...extra } satisfies Data<'/auth/me'>, meta: {}, message: null });

const ME = '**/api/v1/auth/me';
const UNSURE = 'We could not check your sign-in. You may still be signed in.';
const COVER_FAILED = 'We could not check who is signed in. Nothing is shown or saved until we can.';
const overview = (page: Page) => page.getByRole('heading', { level: 1, name: 'Overview' });
const comeBack = (page: Page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });

const outages: { name: string; handler: (r: Route) => Promise<void> | void }[] = [
  { name: 'answers 500', handler: refuse(500) },
  { name: 'is offline', handler: (r) => r.abort('internetdisconnected') },
  { name: 'never answers', handler: () => {} },
];

for (const outage of outages) {
  test(`after a failed sign-out, a session check that ${outage.name} does not show the sign-in screen`, async ({ page }) => {
    await mockApi(page);
    await page.goto('/');
    await expect(overview(page)).toBeVisible({ timeout: 60_000 });
    await page.route('**/api/v1/auth/logout', refuse(500));
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'You are still signed in.' })).toBeVisible();

    await page.route(ME, outage.handler);
    await page.reload();
    await expect(page.getByText(UNSURE)).toBeVisible({ timeout: 20_000 });
    await expect(page).toHaveURL(/:\d+\/$/);
    expect(await axeViolations(page)).toEqual([]);
    await expectNoHorizontalScroll(page);

    await page.unroute(ME, outage.handler);
    await page.getByRole('button', { name: 'Try again' }).focus();
    await page.keyboard.press('Enter');
    await expect(overview(page)).toBeVisible();
  });
}

test('the console opens where AbortSignal.any does not exist (Safari before 17.4)', async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(AbortSignal, 'any'); });
  await mockApi(page);
  await page.goto('/');
  await expect(overview(page)).toBeVisible({ timeout: 60_000 });
});

test('staff can choose to sign in instead while the check is failing', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.route(ME, refuse(500));
  await page.goto('/');
  await page.getByRole('link', { name: 'Sign in instead' }).click({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText(UNSURE)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
});

test('the code step never says "Sign-in expired" while the session is opening', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.goto('/sign-in');
  await page.getByLabel('Email or mobile number').fill('admin@example.test');
  await page.getByLabel('Password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click({ timeout: 60_000 });
  await page.getByLabel('6-digit code').fill('123456');

  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(ME, async (r) => { await held; await r.fallback(); });
  const checking = page.waitForRequest(ME);
  await page.getByRole('button', { name: 'Verify' }).click();
  await checking;
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();
  await expect(page.getByText('Sign-in expired')).toHaveCount(0);
  release();
  await expect(overview(page)).toBeVisible();
});

test('a check that fails right after the code does not go back to sign-in in silence', async ({ page }) => {
  await mockApi(page, { session: 'signedOut' });
  await page.goto('/sign-in');
  await page.getByLabel('Email or mobile number').fill('admin@example.test');
  await page.getByLabel('Password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click({ timeout: 60_000 });
  await page.getByLabel('6-digit code').fill('123456');
  await page.route(ME, refuse(500));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText(UNSURE)).toBeVisible();
  await expect(page).toHaveURL(/:\d+\/$/);
});

test('coming back to a tab notices a sign-out elsewhere', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(overview(page)).toBeVisible({ timeout: 60_000 });
  await page.route(ME, refuse(401, 'UNAUTHENTICATED'));
  await comeBack(page);
  await expect(page).toHaveURL(/\/sign-in$/);
});

test('coming back to a tab shows the account that is signed in now, and keeps the page when the check fails', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await expect(overview(page)).toBeVisible({ timeout: 60_000 });

  const down = refuse(500);
  await page.route(ME, down);
  const failed = page.waitForResponse(ME);
  await comeBack(page);
  await failed;
  await expect(overview(page)).toBeVisible();
  await page.unroute(ME, down);

  await page.route(ME, account({ id: '01a1ec01-0000-7000-8000-00000000a002', email: 'other@example.test' }));
  await comeBack(page);
  await expect(page.locator('.console__account')).toContainText(/other@example\.test/);
});

const otherWindowChanged = (page: Page) => page.evaluate(() => { new BroadcastChannel('mediconnect-session').postMessage('changed'); });
const addClinic = async (page: Page) => {
  await mockApi(page);
  await page.goto('/clinics');
  await page.getByRole('button', { name: 'Add a clinic' }).click({ timeout: 60_000 });
  await page.getByLabel('Organization name').fill('Synthetic Group');
  await page.getByLabel('Clinic name').fill('Synthetic Clinic');
  await page.getByLabel('First location name').fill('Main');
  await page.getByLabel('Street address').fill('1 Test Street');
  await page.getByLabel('City').fill('Makati');
};

test('another window changing who is signed in covers the form while the check fails (review-6w7 m-6)', async ({ page }) => {
  await addClinic(page);
  const down = refuse(500);
  await page.route(ME, down);
  await otherWindowChanged(page);
  await expect(page.getByText(COVER_FAILED)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create clinic' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);

  // The same person again: what was typed is still there.
  await page.unroute(ME, down);
  await page.getByRole('button', { name: 'Try again' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(COVER_FAILED)).toHaveCount(0);
  await expect(page.getByLabel('Organization name')).toHaveValue('Synthetic Group');
});

const posts = (page: Page) => {
  const sent: (string | null)[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/admin/clinics')) sent.push(r.headers()['x-account-id'] ?? null);
  });
  return sent;
};

test('a save names the signed-in account, and 409 ACCOUNT_CHANGED drops the form (review-6w8 M-1)', async ({ page }) => {
  await addClinic(page);
  const sent = posts(page);
  await page.route('**/api/v1/admin/clinics', (r) => (r.request().method() === 'POST' ? refuse(409, 'ACCOUNT_CHANGED')(r) : r.fallback()));
  await page.route(ME, account({ id: '01a1ec01-0000-7000-8000-00000000a002', email: 'other@example.test' }));
  await page.getByRole('button', { name: 'Create clinic' }).click();
  await expect(page.locator('.console__account')).toContainText(/other@example\.test/);
  await expect(page.getByLabel('Organization name')).toHaveCount(0);
  expect(sent).toEqual([admin.id]);
});

test('a save sends nothing when the focus check failed (review-6w8 M-1)', async ({ page }) => {
  await addClinic(page);
  const sent = posts(page);
  await page.route(ME, refuse(500));
  const failed = page.waitForResponse(ME);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await failed;
  await page.getByRole('button', { name: 'Create clinic' }).click();
  await expect(page.getByText(/nothing was sent/)).toBeVisible();
  expect(sent).toEqual([]);
});

test('the cover lies over an open dialog and stays usable', async ({ page }) => {
  await mockApi(page, { roles: ['FINANCE_OFFICER'] });
  await page.goto('/refunds');
  await page.getByRole('button', { name: /Approve/ }).first().click({ timeout: 60_000 });
  await expect(page.getByRole('dialog')).toBeVisible();
  const down = refuse(500);
  await page.route(ME, down);
  await otherWindowChanged(page);
  await expect(page.getByText(COVER_FAILED)).toBeVisible();
  await page.unroute(ME, down);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(COVER_FAILED)).toHaveCount(0);
});

test('a late answer does not move the next person (review-6w7 m-6)', async ({ page }) => {
  await addClinic(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/v1/admin/clinics', async (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    await held;
    await answer(201, { success: true, data: { id: '01a1ec01-0000-7000-8000-00000000c009' } satisfies Part<Data<'/admin/clinics', 'post'>>, meta: {}, message: null })(r).catch(() => {});
  });
  const sent = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/admin/clinics'));
  await page.getByRole('button', { name: 'Create clinic' }).click();
  await sent;
  await page.route(ME, account({ id: '01a1ec01-0000-7000-8000-00000000a002', email: 'other@example.test' }));
  await otherWindowChanged(page);
  await expect(page.locator('.console__account')).toContainText(/other@example\.test/);
  release();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/\/clinics$/);
});

test('the two-step set-up page is built again when another window changes who is signed in (review-6w9 m-1)', async ({ page }) => {
  await mockApi(page, { session: 'mfaSetup' });
  await page.goto('/mfa/setup');
  await page.getByLabel('Current password').fill('Correct-horse-42', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Show setup key' }).click();
  await page.getByLabel('6-digit code').fill('654321');
  const down = refuse(500);
  await page.route(ME, down);
  await otherWindowChanged(page);
  await expect(page.getByText(COVER_FAILED)).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.unroute(ME, down);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText(COVER_FAILED)).toHaveCount(0);
  await expect(page.getByLabel('6-digit code')).toHaveCount(0);
  await expect(page.getByLabel('Current password')).toHaveValue('');
});

test('a save turned away for another account says so once (review-6w9 m-4)', async ({ page }) => {
  await addClinic(page);
  await page.route('**/api/v1/admin/clinics', (r) => (r.request().method() === 'POST' ? refuse(409, 'ACCOUNT_CHANGED')(r) : r.fallback()));
  await page.route(ME, account({ id: '01a1ec01-0000-7000-8000-00000000a002', email: 'other@example.test' }));
  await page.getByRole('button', { name: 'Create clinic' }).click();
  await expect(page.getByText('Another account is now signed in here. Your last action was not carried out.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Dismiss' }).press('Enter');
  await expect(page.getByText('Your last action was not carried out.')).toHaveCount(0);
});
