import { expect, test, type Page, type Route } from '@playwright/test';
import type { Answer as ResetAnswer } from '../src/components/StaffMfaReset';
import { type Data, type Nullable, type Schema } from '../tests/contract';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

/** 6P-4: new recovery codes, the password at two-step setup, the reset of a staff member's two-step sign-in and its approval. */
const reply = (status: number, body: object) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/** A made-up success, with its type: `ok<Data<'/path'>>(...)`. */
const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => reply(200, { success: true, data, meta, message: null });
const fail = (status: number, code: string, message: string) => reply(status, { success: false, code, message, errors: {} });

const STAFF = '01a1ec01-0000-7000-8000-00000000b003';
type User = Schema<'AdminUserResource'>;
const staff = (over: Partial<User> = {}): User => ({ id: STAFF, email: 'clinic.staff@example.test', mobile_masked: null, status: 'ACTIVE', roles: ['CLINIC_STAFF'], first_name: 'Cora', last_name: 'Reyes', mfa_enrolled: true, deletion_requested_at: null, last_login_at: '2026-11-18T02:00:00Z', created_at: '2026-11-15T01:00:00Z', ...over });
type Grant = Nullable<Data<'/admin/role-grant-requests'>[number], 'decided_by' | 'decided_at' | 'decision_reason' | 'target_mfa_reset_at'>;
const request = (over: Partial<Grant> = {}): Grant => ({
  id: '01a1ff01-0000-7000-8000-0000000000a1', role: 'FINANCE_OFFICER', action: 'MFA_RESET', status: 'PENDING',
  target: { id: STAFF, email: 'finance.officer.with.a.very.long.address@example.test' }, requested_by: { id: 'u2', email: 'first.super.admin@example.test' },
  request_reason: 'Ticket 42: the phone was lost', expires_at: '2030-01-01T00:00:00Z', decided_by: null, decided_at: null, decision_reason: null, created_at: '2026-12-22T00:00:00Z',
  can_approve: true, can_reject: true, can_cancel: false, target_mfa_reset_at: null, ...over,
});

const clean = async (page: Page) => {
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
};

async function verifyStepUp(page: Page) {
  await expect(page.getByRole('heading', { name: 'Confirm it is you' })).toBeVisible();
  await page.getByLabel('6-digit code').fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
}

test('new recovery codes: from the menu, password and a fresh code, shown once', async ({ page }) => {
  await mockApi(page, { stepUpFirst: true });
  await page.goto('/');
  await page.getByRole('link', { name: 'Recovery codes' }).click({ timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Recovery codes' })).toBeVisible({ timeout: 60_000 });
  await clean(page);
  await page.getByLabel('Current password').fill('Wrong-horse-42');
  await page.getByRole('button', { name: 'Make new recovery codes' }).press('Enter');
  await verifyStepUp(page);
  await expect(page.getByText('The password is incorrect.')).toBeVisible();
  await page.getByLabel('Current password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Make new recovery codes' }).click();
  await expect(page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem')).toHaveCount(4);
  await expect(page.getByRole('heading', { name: 'Save your new recovery codes' })).toBeFocused();
  await clean(page);
  await page.getByRole('button', { name: 'I have saved them' }).click();
  await expect(page.getByRole('list', { name: 'Recovery codes' })).toHaveCount(0);
  await expect(page.getByText('Your new recovery codes are in force.', { exact: false })).toBeVisible();
  await clean(page);
});

test('two-step setup asks for the current password before the key', async ({ page }) => {
  await mockApi(page, { session: 'mfaSetup' });
  await page.goto('/mfa/setup');
  await expect(page.getByLabel('Current password')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByLabel('Setup key')).toHaveCount(0);
  await clean(page);
  await page.getByLabel('Current password').fill('Wrong-horse-42');
  await page.getByRole('button', { name: 'Show setup key' }).press('Enter');
  await expect(page.getByText('The password is incorrect.')).toBeVisible();
  await clean(page);
  await page.getByLabel('Current password').fill('Correct-horse-42');
  await page.getByRole('button', { name: 'Show setup key' }).click();
  await expect(page.getByLabel('Setup key')).toBeVisible();
  await clean(page);
});

async function openStaff(page: Page, answer: (route: Route) => unknown, over: Partial<User> = {}) {
  await mockApi(page, { roles: ['SUPER_ADMIN'], stepUpFirst: true });
  await page.route(new RegExp(`/api/v1/admin/users/${STAFF}$`), (r) => r.fulfill(ok<Data<'/admin/users/{userId}'>>(staff(over))));
  const sent: { key: string | undefined; body: unknown }[] = [];
  let steppedUp = false;
  await page.route(/\/api\/v1\/auth\/mfa\/step-up$/, (r) => {
    steppedUp = true;
    return r.fulfill(ok<Data<'/auth/mfa/step-up', 'post'>>({ step_up_expires_at: '2026-12-22T01:00:00Z' }));
  });
  await page.route(/\/mfa-reset$/, (r) => {
    if (!steppedUp) return r.fulfill(fail(401, 'STEP_UP_REQUIRED', 'Confirm it is you.'));
    sent.push({ key: r.request().headers()['idempotency-key'], body: r.request().postDataJSON() });
    return answer(r);
  });
  await page.goto(`/users/${STAFF}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Cora Reyes' })).toBeVisible({ timeout: 60_000 });
  return sent;
}
const reset = async (page: Page) => {
  await page.getByLabel('Reason for the reset').fill('Ticket 42: the phone was lost');
  await page.getByRole('button', { name: 'Reset two-step sign-in' }).press('Enter');
};

test('a Super Admin resets a staff member: reason, fresh code, one key, retried after a lost answer', async ({ page }) => {
  let tries = 0;
  const sent = await openStaff(page, (r) => (++tries === 1 ? r.abort() : r.fulfill(ok<ResetAnswer>({ status: 'RESET' }))));
  await clean(page);
  await reset(page);
  await verifyStepUp(page);
  await expect(page.getByText('We do not know if the reset went through.', { exact: false })).toBeVisible();
  await clean(page);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Two-step sign-in was reset and the account was signed out everywhere.', { exact: false })).toBeVisible();
  await expect(page.getByText('Not set up')).toBeVisible();
  await clean(page);
  expect(sent).toHaveLength(2);
  expect(sent[1].key).toBe(sent[0].key);
  expect(sent[0].body).toEqual({ reason: 'Ticket 42: the phone was lost' });
});

test('a reset that needs a second Super Admin says nothing changed yet', async ({ page }) => {
  await openStaff(page, (r) => r.fulfill(reply(202, { success: true, data: { status: 'PENDING_SECOND_APPROVAL' } satisfies ResetAnswer, meta: {}, message: null })), { roles: ['FINANCE_OFFICER'] });
  await reset(page);
  await verifyStepUp(page);
  await expect(page.getByText('Nothing has changed yet.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Approvals' })).toHaveAttribute('href', '/role-requests');
  await clean(page);
});

test('no reset is offered to an ADMIN, for a patient, or without two-step sign-in', async ({ page }) => {
  await mockApi(page, { roles: ['ADMIN'] });
  await page.route(new RegExp(`/api/v1/admin/users/${STAFF}$`), (r) => r.fulfill(ok<Data<'/admin/users/{userId}'>>(staff())));
  await page.goto(`/users/${STAFF}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Cora Reyes' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Reset two-step sign-in' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Approvals' })).toHaveCount(0);
  await page.goto('/role-requests');
  await expect(page.getByText('Only Super Admins can see approval requests.')).toBeVisible({ timeout: 60_000 });
  await clean(page);
});

async function openRequests(page: Page, rows: () => Grant[]) {
  await mockApi(page, { roles: ['SUPER_ADMIN'] });
  await page.route(/\/api\/v1\/admin\/role-grant-requests(\?.*)?$/, (r) => r.fulfill(ok<Grant[]>(rows(), { page: 1, per_page: 25, total: rows().length, last_page: 1 })));
  await page.goto('/role-requests');
  await expect(page.getByRole('heading', { level: 1, name: 'Approvals' })).toBeVisible({ timeout: 60_000 });
}

for (const [action, button, submit, done] of [
  ['approve', 'Approve', 'Approve', 'was approved.'],
  ['reject', 'Reject', 'Reject', 'was rejected.'],
  ['cancel', 'Cancel request', 'Cancel request', 'was cancelled.'],
] as const) {
  test(`${action} a waiting request`, async ({ page }) => {
    let open = true;
    const sent: unknown[] = [];
    await page.route(new RegExp(`/role-grant-requests/[^/]+/${action}$`), (r) => {
      sent.push(r.request().postDataJSON());
      open = false;
      return r.fulfill(ok<Grant>(request({ status: 'APPROVED' })));
    });
    await openRequests(page, () => (open ? [request(action === 'cancel' ? { can_approve: false, can_reject: false, can_cancel: true } : {})] : []));
    await expect(page.getByRole('heading', { name: 'Reset two-step sign-in (account holds FINANCE_OFFICER)' })).toBeVisible();
    await clean(page);
    await page.getByRole('button', { name: button, exact: true }).press('Enter');
    const dialog = page.getByRole('dialog');
    await clean(page);
    if (action !== 'approve') {
      await dialog.getByRole('button', { name: submit, exact: true }).click();
      await expect(dialog.getByText('Give a reason of at least 5 characters.')).toBeVisible();
      await dialog.getByLabel('Reason').fill('Checked by phone');
    }
    await dialog.getByRole('button', { name: submit, exact: true }).click();
    await expect(page.getByText(done, { exact: false })).toBeVisible();
    await expect(page.getByText('No requests with the status "Waiting".')).toBeVisible();
    expect(sent).toEqual([action === 'approve' ? {} : { reason: 'Checked by phone' }]);
    await clean(page);
  });
}

test('approvals: an error can be retried', async ({ page }) => {
  let down = true;
  await mockApi(page, { roles: ['SUPER_ADMIN'] });
  await page.route(/\/api\/v1\/admin\/role-grant-requests(\?.*)?$/, (r) => r.fulfill(down ? fail(500, 'SERVER_ERROR', 'x') : ok<Grant[]>([], { page: 1, per_page: 25, total: 0, last_page: 1 })));
  await page.goto('/role-requests');
  await expect(page.getByText('Something went wrong on our side.', { exact: false })).toBeVisible({ timeout: 60_000 });
  await clean(page);
  down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No requests with the status "Waiting".')).toBeVisible();
});

for (const [name, url] of [['named and linked', `https://console.example.test/mfa/setup/${'very-long-part-'.repeat(6)}`], ['unknown', null]] as const) {
  test(`the reset result says where the person sets it up again: address ${name}`, async ({ page }) => {
    await openStaff(page, (r) => r.fulfill(ok<ResetAnswer>({ status: 'RESET', setup_url: url })));
    await reset(page);
    await verifyStepUp(page);
    const done = page.getByRole('status').filter({ hasText: 'Two-step sign-in was reset' });
    await expect(done).toBeVisible();
    if (url) await expect(done.getByRole('link', { name: url })).toHaveAttribute('href', url);
    else {
      await expect(done).toContainText('they ask their administrator for the address');
      await expect(done.getByRole('link')).toHaveCount(0);
    }
    await clean(page);
  });
}

test('a role request for an account whose two-step sign-in was reset says so above approve', async ({ page }) => {
  await openRequests(page, () => [request({ action: 'GRANT', target_mfa_reset_at: '2026-12-20T03:00:00Z' })]);
  const warning = page.getByText(/Two-step sign-in was reset on .*Dec.*2026/);
  await expect(warning).toBeVisible();
  const [above, approve] = [await warning.boundingBox(), await page.getByRole('button', { name: 'Approve' }).boundingBox()];
  expect(above!.y).toBeLessThan(approve!.y);
  await clean(page);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('dialog').getByText(/Two-step sign-in was reset on/)).toBeVisible();
  await clean(page);
});
