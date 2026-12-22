import { expect, test, type Page, type Route } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

const refuse = (status: number) => (r: Route) =>
  r.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ success: false, message: 'Refused.', errors: {}, code: status === 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR', request_id: null }) });

const failures: { name: string; url: string; handler: (r: Route) => Promise<void> }[] = [
  { name: 'the network is down', url: '**/api/v1/auth/logout', handler: (r) => r.abort('internetdisconnected') },
  { name: 'the server answers 500', url: '**/api/v1/auth/logout', handler: refuse(500) },
  { name: 'the CSRF step is offline', url: '**/sanctum/csrf-cookie', handler: (r) => r.abort('internetdisconnected') },
  { name: 'the CSRF step answers 500', url: '**/sanctum/csrf-cookie', handler: refuse(500) },
  { name: 'the token is refused twice (419)', url: '**/api/v1/auth/logout', handler: refuse(419) },
];

const callers: { name: string; path: string; heading: string; options: Parameters<typeof mockApi>[1] }[] = [
  { name: 'console header', path: '/', heading: 'Overview', options: {} },
  { name: 'no-access screen', path: '/', heading: 'No access', options: { roles: ['PATIENT'] } },
  { name: 'MFA setup', path: '/mfa/setup', heading: 'Set up two-step verification', options: { session: 'mfaSetup' } },
];

async function open(page: Page, caller: (typeof callers)[number]) {
  await mockApi(page, caller.options);
  await page.goto(caller.path);
  await expect(page.getByRole('heading', { level: 1, name: caller.heading })).toBeVisible({ timeout: 60_000 });
  // MFA setup sends its own CSRF request on load: let it finish before a test changes that route.
  if (caller.path === '/mfa/setup') await expect(page.getByLabel('Setup key')).toBeVisible();
}

const signOut = (page: Page) => page.getByRole('button', { name: 'Sign out', exact: true }).click();

for (const caller of callers) {
  test.describe(`sign out from the ${caller.name}`, () => {
    for (const failure of failures) {
      test(`stays signed in when ${failure.name}, survives reload, and the retry signs out`, async ({ page }) => {
        await open(page, caller);
        await page.route(failure.url, failure.handler);
        await signOut(page);

        const alert = page.getByRole('alert').filter({ hasText: /You are still signed in\.|We could not confirm that you are signed out\./ });
        await expect(alert).toBeVisible();
        const retry = alert.getByRole('button', { name: 'Try signing out again' });
        await expect(retry).toBeFocused();
        await expect(page).toHaveURL(new RegExp(`${caller.path}$`));
        expect(await axeViolations(page)).toEqual([]);
        await expectNoHorizontalScroll(page);

        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: caller.heading })).toBeVisible();

        await signOut(page);
        await expect(retry).toBeVisible();
        await page.unroute(failure.url, failure.handler);
        await retry.click();
        await expect(page).toHaveURL(/\/sign-in$/);
      });
    }

    test('401 counts as signed out', async ({ page }) => {
      await open(page, caller);
      await page.route('**/api/v1/auth/logout', refuse(401));
      await signOut(page);
      await expect(page).toHaveURL(/\/sign-in$/);
    });

    test('one 419 is retried with a fresh CSRF token', async ({ page }) => {
      await open(page, caller);
      let csrf = 0;
      let posts = 0;
      await page.route('**/sanctum/csrf-cookie', (r) => { csrf += 1; return r.fallback(); });
      await page.route('**/api/v1/auth/logout', (r) => (++posts === 1 ? refuse(419)(r) : r.fallback()));
      const before = csrf;
      await signOut(page);
      await expect(page).toHaveURL(/\/sign-in$/);
      expect(posts).toBe(2);
      expect(csrf - before).toBe(2);
    });
  });
}
