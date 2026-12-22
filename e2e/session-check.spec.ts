import { expect, test, type Page, type Route } from '@playwright/test';
import { admin, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

const answer = (status: number, body: unknown) => (r: Route) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const refuse = (status: number, code = 'SERVER_ERROR') => answer(status, { success: false, message: 'Refused.', errors: {}, code, request_id: null });
const account = (extra: object) => answer(200, { success: true, data: { ...admin, ...extra }, meta: {}, message: null });

const ME = '**/api/v1/auth/me';
const UNSURE = 'We could not check your sign-in. You may still be signed in.';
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
  await expect(page.getByRole('heading', { name: 'Two-step verification' })).toBeVisible();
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
