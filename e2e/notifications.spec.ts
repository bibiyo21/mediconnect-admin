import { expect, test, type Page } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

/** Staff in-app notifications (6W-6). Synthetic data only. */
const note = (n: number, extra: object = {}) => ({
  id: `01a1ff01-0000-7000-8000-00000000000${n}`, type: 'rbac.role_grant_requested', title: `Approval needed ${n}`,
  body: 'A privileged access request is waiting for a second SUPER_ADMIN. Open MediConnect to review it.',
  data: { role_grant_request_id: '01a1ff01-0000-7000-8000-0000000000a1' }, read_at: null, created_at: '2026-12-20T01:00:00Z', ...extra,
});

async function inbox(page: Page, options: { empty?: boolean; fail?: boolean } = {}) {
  await mockApi(page, { roles: ['SUPER_ADMIN'] });
  const state = { fail: options.fail ?? false, read: [] as string[] };
  await page.route(/\/api\/v1\/notifications(\/[^?]*)?(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const ok = (data: unknown, meta: object = {}) => route.fulfill({ json: { success: true, data, meta, message: null } });
    if (url.pathname.endsWith('/read')) {
      state.read.push(url.pathname.split('/').at(-2)!);
      return ok(note(1, { read_at: '2026-12-21T00:00:00Z' }));
    }
    if (state.fail) return route.fulfill({ status: 500, json: { success: false, message: 'Server error.', errors: {}, code: 'SERVER_ERROR' } });
    const unread = options.empty ? 0 : state.read.length ? 0 : 1;
    if (url.searchParams.get('cursor') === 'two') return ok([note(3)], { next_cursor: null, unread_count: unread });
    return ok(options.empty ? [] : [note(1), note(2, { read_at: '2026-12-20T02:00:00Z' })], { next_cursor: options.empty ? null : 'two', unread_count: unread });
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
  await expect(page.getByRole('button', { name: /mark all/i })).toHaveCount(0);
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
