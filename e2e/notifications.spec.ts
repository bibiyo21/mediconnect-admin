import { expect, test, type Page } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { anAccount, type Data, type Schema } from '../tests/contract';

/** Staff in-app notifications (6W-6). Synthetic data only. */
type Note = Schema<'NotificationResource'>;
const note = (n: number, extra: Partial<Note> = {}): Note => ({
  id: `01a1ff01-0000-7000-8000-00000000000${n}`, type: 'rbac.role_grant_requested', title: `Approval needed ${n}`,
  body: 'A privileged access request is waiting for a second SUPER_ADMIN. Open MediConnect to review it.',
  data: { role_grant_request_id: '01a1ff01-0000-7000-8000-0000000000a1' }, read_at: null, created_at: '2026-12-20T01:00:00Z', ...extra,
});

async function inbox(page: Page, options: { empty?: boolean; fail?: boolean } = {}) {
  await mockApi(page, { roles: ['SUPER_ADMIN'] });
  const state = { fail: options.fail ?? false, read: [] as string[] };
  await page.route(/\/api\/v1\/notifications(\/[^?]*)?(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => route.fulfill({ json: { success: true, data, meta, message: null } });
    if (url.pathname.endsWith('/read-all')) {
      state.read.push(route.request().postDataJSON().up_to_id);
      return ok<Data<'/notifications/read-all', 'post'>>({ unread_count: 0 });
    }
    if (url.pathname.endsWith('/read')) {
      state.read.push(url.pathname.split('/').at(-2)!);
      return ok<Data<'/notifications/{notificationId}/read', 'post'>>(note(1, { read_at: '2026-12-21T00:00:00Z' }), { unread_count: 0 });
    }
    if (state.fail) return route.fulfill({ status: 500, json: { success: false, message: 'Server error.', errors: {}, code: 'SERVER_ERROR' } });
    const unread = options.empty ? 0 : state.read.length ? 0 : 1;
    if (url.pathname.endsWith('/unread-count')) return ok<Data<'/notifications/unread-count'>>({ unread_count: unread });
    if (url.searchParams.get('cursor') === 'two') return ok<Data<'/notifications'>>([note(3)], { next_cursor: null, unread_count: unread });
    return ok<Data<'/notifications'>>(options.empty ? [] : [note(1), note(2, { read_at: '2026-12-20T02:00:00Z' })], { next_cursor: options.empty ? null : 'two', unread_count: unread });
  });
  return state;
}

async function checkPage(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
}

test('list, mark one read by keyboard, and show more', async ({ page }) => {
  const state = await inbox(page);
  await page.goto('/notifications');
  await expect(page.getByText('1 unread.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Notifications (1 unread)' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mark all as read' })).toBeVisible();
  await checkPage(page);

  await page.getByRole('button', { name: /^Mark as read/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('No unread notifications.')).toBeVisible();
  await expect(page.locator(`[data-id="${note(1).id}"]`)).toBeFocused();
  expect(state.read).toEqual([note(1).id]);

  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByRole('heading', { name: 'Approval needed 3' })).toBeVisible();
});

test('empty state', async ({ page }) => {
  await inbox(page, { empty: true });
  await page.goto('/notifications');
  await expect(page.getByText('You have no notifications.')).toBeVisible();
  await checkPage(page);
});

test('a failure is said, and can be retried', async ({ page }) => {
  const state = await inbox(page, { fail: true });
  await page.goto('/notifications');
  await expect(page.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
  await expect(page.getByText('You have no notifications.')).toHaveCount(0);
  await checkPage(page);
  state.fail = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Approval needed 1' })).toBeVisible();
});

test('signing out leaves nothing of the list behind', async ({ page }) => {
  await inbox(page);
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Approval needed 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByText('Approval needed 1')).toHaveCount(0);
});

test('a second window signing in as someone else clears the first, even before the new list arrives', async ({ page, context }) => {
  await inbox(page);
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Approval needed 1' })).toBeVisible();
  // Another account takes over the session; its list is never answered.
  await page.route(/\/api\/v1\/auth\/me$/, (route) => route.fulfill({ json: { success: true, meta: {}, message: null, data: anAccount({ id: 'other', email: 'other.admin@example.test', roles: ['SUPER_ADMIN'] }) satisfies Data<'/auth/me'> } }));
  await page.route(/\/api\/v1\/notifications(\?.*)?$/, () => {});
  const other = await context.newPage();
  await other.goto('/icon.svg');
  await other.evaluate(() => new BroadcastChannel('mediconnect-session').postMessage('changed'));
  await expect(page.getByText('Approval needed 1')).toHaveCount(0);
});

test('a refused mark is said and the session is checked; a failed refresh retries page 1', async ({ page }) => {
  const state = await inbox(page);
  await page.goto('/notifications');
  await expect(page.getByText('1 unread.')).toBeVisible();
  let checks = 0;
  page.on('request', (r) => { if (r.url().endsWith('/auth/me')) checks += 1; });
  await page.route(/\/notifications\/[^/]+\/read$/, (route) => route.fulfill({ status: 404, json: { success: false, message: 'Not found.', errors: {}, code: 'NOT_FOUND' } }));
  await page.getByRole('button', { name: /^Mark as read/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Not found.' })).toBeVisible();
  await expect.poll(() => checks).toBeGreaterThan(0);

  state.fail = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  state.fail = false;
  const again = page.waitForRequest(/\/notifications(\?.*)?$/);
  await page.getByRole('button', { name: 'Try again' }).click();
  expect((await again).url()).not.toContain('cursor');
});

test('mark all read up to the newest notice on screen', async ({ page }) => {
  const state = await inbox(page);
  await page.goto('/notifications');
  await page.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(page.getByText('No unread notifications.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Mark/ })).toHaveCount(0);
  expect(state.read).toEqual([note(1).id]);
  await checkPage(page);
});

test('a notice about a requested two-step reset shows the server’s generic text', async ({ page }) => {
  await inbox(page);
  const item = note(4, { type: 'rbac.mfa_reset_requested', title: 'Two-step reset requested', body: 'A second SUPER_ADMIN has to approve it. Open MediConnect to review it.', data: {} });
  await page.route(/\/api\/v1\/notifications(\?.*)?$/, (route) => route.fulfill({ json: { success: true, data: [item] satisfies Data<'/notifications'>, meta: { next_cursor: null, unread_count: 1 }, message: null } }));
  await page.goto('/notifications');
  await expect(page.getByRole('heading', { name: 'Two-step reset requested' })).toBeVisible();
  await checkPage(page);
});

test('a refund review notice links to that refund', async ({ page }) => {
  await inbox(page);
  const refund = '01a1ee01-0000-7000-8000-0000000fd008';
  await page.route(/\/api\/v1\/notifications(\?.*)?$/, (r) => r.fulfill({ json: { success: true, data: [note(1, { type: 'payments.refund_review', title: 'A refund needs review', body: 'Open the refunds that need review.', data: { refund_id: refund } })] satisfies Data<'/notifications'>, meta: { next_cursor: null, unread_count: 1 }, message: null } }));
  await page.goto('/notifications');
  await expect(page.getByRole('link', { name: /^Open the refund/ })).toHaveAttribute('href', `/refunds?view=needs_review&refund=${refund}`);
  await checkPage(page);
});
