import { expect, test, type Page } from '@playwright/test';
import type { paths } from '@mediconnect/api-client';
import { admin, axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type Data } from '../tests/contract';

/** Clinic member invitations (HAG-125): the clinic invites, sees what is waiting, and withdraws. Synthetic data only. */
const CLINIC = '/clinics/01a1ec01-0000-7000-8000-00000000c001';
const LIST = /\/api\/v1\/clinics\/[^/]+\/member-invitations(\?.*)?$/;
const ONE = /\/api\/v1\/clinics\/[^/]+\/member-invitations\/[^/?]+$/;
const LONG = 'a.very.long.address.without.any.break.point.for.the.narrow.screen@subdomain.example.test';

const body = (status: number, data: object) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
type Invitation = Data<'/clinics/{clinicId}/member-invitations'>[number];
/** A made-up success, with its type: `answer<Data<'/path'>>(...)`. */
const answer = <T = never,>(data: NoInfer<T>, meta: object) => body(200, { success: true, data, meta, message: null });
const refuse = (status: number, code: string, message: string) => body(status, { success: false, message, errors: {}, code, request_id: null });
const waiting = (contact: string, over: Partial<Invitation> = {}): Invitation => ({ id: 'inv9', contact, member_role: 'CLINIC_MANAGER', clinic_location_id: '01a1ec01-0000-7000-8000-00000000l001', status: 'WAITING', invited_at: '2026-11-18T02:00:00Z', expires_at: '2026-12-02T02:00:00Z', ...over });
const one = { page: 1, per_page: 25, total: 1, last_page: 1 };

async function open(page: Page) {
  await page.goto(CLINIC);
  const staff = page.getByRole('region', { name: 'Staff', exact: true });
  await expect(staff.getByRole('heading', { name: 'Waiting' })).toBeVisible({ timeout: 60_000 });
  return staff;
}

async function invite(page: Page, email: string) {
  await page.getByLabel('Their email address').fill(email);
  await page.getByRole('button', { name: 'Invite staff member' }).click();
}

test('the waiting list shows the contact, role, location and dates, and fits the screen with axe', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.route(LIST, (r) => r.fulfill(answer<Invitation[]>([waiting(LONG), waiting('+639171234567', { id: 'inv8', member_role: 'CLINIC_STAFF', clinic_location_id: null })], { ...one, total: 2 })));
  const staff = await open(page);
  const rows = staff.getByRole('list', { name: 'Waiting invitations' }).getByRole('listitem');
  await expect(rows.first()).toContainText(LONG);
  await expect(rows.first()).toContainText('Manager');
  await expect(rows.first()).toContainText('Makati branch');
  await expect(rows.first()).toContainText('Sent Nov 18, 2026');
  await expect(rows.first()).toContainText('Ends Dec 2, 2026');
  await expect(rows.nth(1)).toContainText('Every location');
  // Nothing may hint at an account or a refusal.
  await expect(staff).not.toContainText(/account|declin|not registered|signed up/i);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('no invitations, then a failed list that can be tried again', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  let fail = true;
  await page.route(LIST, (r) => (fail ? r.fulfill(refuse(500, 'SERVER_ERROR', 'Server Error')) : r.fulfill(answer<Invitation[]>([], { ...one, total: 0 }))));
  const staff = await open(page);
  await expect(staff.getByText('Something went wrong on our side. Please try again.')).toBeVisible();
  fail = false;
  await staff.getByRole('button', { name: 'Try again' }).click();
  await expect(staff.getByText('No invitations are waiting.')).toBeVisible();
});

test('the 26th waiting invitation can be reached', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.route(LIST, (r) => {
    const at = Number(new URL(r.request().url()).searchParams.get('page') ?? 1);
    return r.fulfill(answer<Invitation[]>([waiting(`page${at}@example.test`, { id: `p${at}` })], { page: at, per_page: 25, total: 26, last_page: 2 }));
  });
  const staff = await open(page);
  await staff.getByRole('button', { name: 'Next' }).click();
  await expect(staff.getByText('page2@example.test')).toBeVisible();
});

test('already a member and already invited are said at the field, and nothing is called sent', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const staff = await open(page);
  const field = staff.getByLabel('Their email address');
  await invite(page, 'clinic.staff@example.test');
  await expect(staff.getByText('This person is already a member here.')).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await invite(page, 'eva.cruz@example.test');
  await expect(staff.getByText('You have already invited this address here.')).toBeVisible();
  await expect(staff.getByText('Invitation saved.', { exact: false })).toHaveCount(0);
  await expect(field).toHaveValue('eva.cruz@example.test');
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('withdrawing asks first, sends once, and keeps the address out of the notice', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'DELETE') sent.push(r.url()); });
  const staff = await open(page);
  const start = staff.getByRole('button', { name: 'Withdraw the invitation to eva.cruz@example.test' });
  await start.click();
  const dialog = page.getByRole('dialog', { name: 'Withdraw this invitation?' });
  await expect(dialog).toContainText('eva.cruz@example.test');
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(sent).toEqual([]);
  await start.press('Enter');
  await dialog.getByRole('button', { name: 'Withdraw invitation' }).click();
  await expect(dialog).toBeHidden();
  await expect(staff.getByText('Invitation withdrawn.')).toBeVisible();
  await expect(staff.getByText('No invitations are waiting.')).toBeVisible();
  await expect(staff).not.toContainText('eva.cruz@example.test');
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/member-invitations\/inv1$/);
});

test('an invitation that is no longer open is explained and both lists are read again', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  let gone = false;
  await page.route(ONE, (r) => { gone = true; return r.fulfill(refuse(409, 'INVALID_STATE_TRANSITION', 'This invitation is no longer open.')); });
  await page.route(LIST, (r) => r.fulfill(answer<Invitation[]>(gone ? [] : [waiting('eva.cruz@example.test')], { ...one, total: gone ? 0 : 1 })));
  const staff = await open(page);
  await staff.getByRole('button', { name: /^Withdraw the invitation/ }).click();
  const reread = page.waitForRequest((r) => r.url().endsWith('/management'));
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw invitation' }).click();
  await reread;
  await expect(staff.getByText('This invitation is no longer open.')).toBeVisible();
  await expect(staff.getByText('No invitations are waiting.')).toBeVisible();
  await expect(staff.getByText('Invitation withdrawn.')).toHaveCount(0);
});

test('a lost answer claims nothing and reads the waiting list again', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members$/, (r) => r.abort());
  await page.route(ONE, (r) => r.abort());
  const staff = await open(page);
  let reread = page.waitForRequest((r) => LIST.test(r.url()) && r.method() === 'GET');
  await invite(page, 'dan.lim@example.test');
  await reread;
  await expect(staff.getByText('We do not know if the invitation was sent. Check the Waiting list before inviting again.')).toBeVisible();
  await expect(staff.getByText('Invitation saved.', { exact: false })).toHaveCount(0);

  await staff.getByRole('button', { name: /^Withdraw the invitation/ }).click();
  reread = page.waitForRequest((r) => LIST.test(r.url()) && r.method() === 'GET');
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw invitation' }).click();
  await reread;
  await expect(staff.getByText('We do not know if the invitation was withdrawn. Check the Waiting list before trying again.')).toBeVisible();
  await expect(staff.getByText('Invitation withdrawn.')).toHaveCount(0);
});

test('the invite button shows pending and sends once', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let posts = 0;
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members$/, async (r) => { posts += 1; await held; await r.fallback(); });
  const staff = await open(page);
  await invite(page, 'dan.lim@example.test');
  const button = staff.getByRole('button', { name: 'Invite staff member' });
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await expect(button).toBeDisabled();
  await expect(staff.getByText('Invitation saved.', { exact: false })).toHaveCount(0);
  release();
  await expect(staff.getByText('Invitation saved.', { exact: false })).toBeVisible();
  expect(posts).toBe(1);
});

const SAVED = 'Invitation saved. We do not send an email. Ask them to sign in to MediConnect with this address, verified, and open Clinic invitations.';

test('a saved invitation says that no email goes out, the same for every address', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const staff = await open(page);
  for (const email of ['dan.lim@example.test', 'nobody.here@example.test']) {
    await invite(page, email);
    await expect(staff.getByLabel('Their email address')).toHaveValue('');
    await expect(staff.getByText(SAVED, { exact: true })).toBeVisible();
  }
  await expect(staff.getByText('Invitation sent.', { exact: false })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('removing a member says that older invitations to them stop working', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const read = page.waitForResponse((r) => r.url().endsWith('/management'));
  const staff = await open(page);
  // The clinic as the server has it after the removal: the page takes it from the answer.
  const { data } = (await (await read).json()) as { data: Data<'/clinics/{clinicId}/management'> };
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members\/[^/?]+$/, (r) => r.fulfill(body(200, { success: true, data: { ...data, members: [] } satisfies Data<'/clinics/{clinicId}/members/{memberId}', 'delete'>, meta: {}, message: null })));
  await staff.getByRole('button', { name: 'Remove Cora Reyes' }).click();
  await confirmRemoval(page);
  await expect(page.getByText('Removed Cora Reyes. Older invitations to this person stop working. To invite them again, withdraw those and send a new one.', { exact: true })).toBeVisible();
  await expect(staff.getByText('No staff yet.')).toBeVisible();
  await expect(staff.getByText('No staff yet.').locator('..')).toBeFocused();
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
});

test('a manager of one location can remove that location’s staff only, never themselves', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const read = page.waitForResponse((r) => r.url().endsWith('/management'));
  await page.goto(CLINIC);
  const { data } = (await (await read).json()) as { data: Data<'/clinics/{clinicId}/management'> };
  const location = data.locations[0];
  const member = (id: string, name: string, role: string, at: string | null, userId = `user-${id}`) =>
    ({ ...data.members[0], id, user_id: userId, name, member_role: role, clinic_location_id: at });
  const limited: Data<'/clinics/{clinicId}/management'> = {
    ...data,
    abilities: { update: false, manage_hours: false, manage_staff: false, manage_doctors: false },
    members: [
      member('me', 'Ada Admin', 'CLINIC_MANAGER', location.id, admin.id),
      member('here', 'Cora Reyes', 'CLINIC_STAFF', location.id),
      member('wide', 'Dan Lim', 'CLINIC_STAFF', null),
    ],
  };
  let removed = false;
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(body(200, { success: true, data: removed ? { ...limited, members: [limited.members[0], limited.members[2]] } : limited, meta: {}, message: null })));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members\/[^/?]+$/, (r) => {
    expect(r.request().url().endsWith('/members/here')).toBe(true);
    removed = true;
    return r.fulfill(body(200, { success: true, data: { ...limited, members: [limited.members[0], limited.members[2]] } satisfies Data<'/clinics/{clinicId}/members/{memberId}', 'delete'>, meta: {}, message: null }));
  });
  await page.reload();
  const staff = page.getByRole('region', { name: 'Staff', exact: true });
  const list = staff.getByRole('list', { name: 'Staff members' });
  await expect(list).toContainText('Cora Reyes', { timeout: 60_000 });
  await expect(list.getByRole('listitem').nth(1)).toContainText(location.name);
  await expect(list.getByRole('listitem').nth(2)).toContainText('Every location');
  await expect(list.getByRole('button')).toHaveCount(1);
  await page.setViewportSize({ width: 320, height: 640 });
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await list.getByRole('button', { name: `Remove Cora Reyes at ${location.name}` }).focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('dialog', { name: 'Remove this staff member?' });
  await expect(question).toContainText(`Cora Reyes (clinic.staff@example.test), front desk staff, ${location.name}.`);
  await expect(question).toContainText(`They lose access to ${location.name} now. Older invitations to this person stop working.`);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await question.getByRole('button', { name: 'Remove' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Removed Cora Reyes.', { exact: false })).toBeVisible();
  await expect(list).not.toContainText('Cora Reyes');
  // The keyboard stays with the list, not at the top of the page.
  await expect(list.locator('..')).toBeFocused();
});

test('a member who was already removed is said, and the list is read again', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const staff = await open(page);
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members\/[^/?]+$/, (r) => r.fulfill(refuse(404, 'NOT_FOUND', 'x')));
  await staff.getByRole('button', { name: 'Remove Cora Reyes' }).click();
  const again = page.waitForRequest((r) => r.url().endsWith('/management'));
  await confirmRemoval(page);
  await again;
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(staff.getByRole('alert')).toContainText('Your request did not remove Cora Reyes.');
  await expect(staff.getByRole('alert').locator('..')).toBeFocused();
});

const MEMBER = /\/api\/v1\/clinics\/[^/]+\/members\/[^/?]+$/;

/** The question before a removal (check-fees27 / admin increment 17, D-1). */
async function confirmRemoval(page: Page) {
  await page.getByRole('dialog', { name: 'Remove this staff member?' }).getByRole('button', { name: 'Remove' }).click();
}

test('removing asks first; Cancel and Escape send nothing and give the keyboard back to the button, on a 320 px screen', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() === 'DELETE') sent.push(r.url()); });
  const staff = await open(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const start = staff.getByRole('button', { name: 'Remove Cora Reyes' });
  await start.focus();
  await page.keyboard.press('Enter');
  const question = page.getByRole('dialog', { name: 'Remove this staff member?' });
  await expect(question).toContainText('Cora Reyes (clinic.staff@example.test), front desk staff, every location.');
  await expect(question).toContainText('They lose access to the whole clinic now. Older invitations to this person stop working.');
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await question.getByRole('button', { name: 'Cancel' }).click();
  await expect(question).toBeHidden();
  await expect(start).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toBeHidden();
  await expect(start).toBeFocused();
  expect(sent).toEqual([]);
});

test('a double press on Remove sends one request, and the button shows it is pending', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(MEMBER, async (r) => { calls += 1; await held; await r.fulfill(refuse(403, 'FORBIDDEN', 'x')); });
  const staff = await open(page);
  await staff.getByRole('button', { name: 'Remove Cora Reyes' }).click();
  const button = page.getByRole('dialog').getByRole('button', { name: 'Remove' });
  await button.dblclick();
  await expect(button).toHaveAttribute('aria-busy', 'true');
  await button.click({ force: true });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeVisible();
  release();
  await expect(staff.getByRole('alert')).toContainText('You do not have permission to do this.');
  await expect(staff.getByRole('list', { name: 'Staff members' })).toContainText('Cora Reyes');
  expect(calls).toBe(1);
});

test('no answer to a removal claims nothing and reads the list again', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  await page.route(MEMBER, (r) => r.abort());
  const staff = await open(page);
  await staff.getByRole('button', { name: 'Remove Cora Reyes' }).click();
  const again = page.waitForRequest((r) => r.url().endsWith('/management'));
  await confirmRemoval(page);
  await again;
  const said = staff.getByText('We do not know if Cora Reyes was removed. Check the list below before trying again.');
  await expect(said).toBeVisible();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(said.locator('..')).toBeFocused();
  await expect(page.getByText('Removed Cora Reyes.', { exact: false })).toHaveCount(0);
});

const MEMBERS = /\/api\/v1\/clinics\/[^/]+\/members$/;
type Sent = paths['/clinics/{clinicId}/members']['post']['requestBody']['content']['application/json'];
const MOBILE_SAVED = 'Invitation saved. We do not send a text message. Ask them to sign in to MediConnect with an account that has this mobile number, verified, and open Clinic invitations.';

/** What each invitation sent. */
function sentBodies(page: Page) {
  const bodies: Sent[] = [];
  page.on('request', (r) => { if (MEMBERS.test(r.url()) && r.method() === 'POST') bodies.push(r.postDataJSON() as Sent); });
  return bodies;
}

test('an invitation can go to a mobile number for one location, by keyboard, on a 320 px screen', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const bodies = sentBodies(page);
  const staff = await open(page);
  await page.setViewportSize({ width: 320, height: 640 });
  const by = staff.getByLabel('Invite by');
  await by.focus();
  await by.selectOption('mobile');
  await expect(staff.getByLabel('Their email address')).toHaveCount(0);
  await page.keyboard.press('Tab');
  const mobile = staff.getByLabel('Their mobile number');
  await expect(mobile).toBeFocused();
  await page.keyboard.type('0917 123 4567');
  await page.keyboard.press('Tab');
  await expect(staff.getByLabel('Role', { exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  const where = staff.getByLabel('Where they work');
  await expect(where).toBeFocused();
  await expect(where.locator('option')).toHaveText(['Every location', 'Makati branch']);
  await where.selectOption({ label: 'Makati branch' });
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(staff.getByText(MOBILE_SAVED, { exact: true })).toBeVisible();
  await expect(mobile).toHaveValue('');
  expect(bodies).toEqual([{ mobile: '0917 123 4567', member_role: 'CLINIC_STAFF', clinic_location_id: '01a1ec01-0000-7000-8000-00000000l001' }]);
});

test('“Every location” sends no location, and only the chosen contact', async ({ page }) => {
  await mockApi(page, { roles: ['CLINIC_MANAGER'] });
  const bodies = sentBodies(page);
  const staff = await open(page);
  // A number typed before changing back is not sent with the address.
  await staff.getByLabel('Invite by').selectOption('mobile');
  await staff.getByLabel('Their mobile number').fill('09171234567');
  await staff.getByLabel('Invite by').selectOption('email');
  await invite(page, 'dan.lim@example.test');
  await expect(staff.getByText(SAVED, { exact: true })).toBeVisible();
  expect(bodies).toEqual([{ email: 'dan.lim@example.test', member_role: 'CLINIC_STAFF' }]);
});

for (const { field, label, message } of [
  { field: 'mobile', label: 'Their mobile number', message: 'Enter a valid Philippine mobile number.' },
  { field: 'clinic_location_id', label: 'Where they work', message: 'The clinic location id field must be a valid UUID.' },
  { field: 'member_role', label: 'Role', message: 'The selected member role is invalid.' },
]) {
  test(`a refusal of ${field} is said at its field, which takes the keyboard`, async ({ page }) => {
    await mockApi(page, { roles: ['CLINIC_MANAGER'] });
    await page.route(MEMBERS, (r) => r.fulfill(body(422, { success: false, message, errors: { [field]: [message] }, code: 'VALIDATION_FAILED', request_id: null })));
    const staff = await open(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await staff.getByLabel('Invite by').selectOption('mobile');
    await staff.getByLabel('Their mobile number').fill('12345');
    await staff.getByRole('button', { name: 'Invite staff member' }).click();
    const control = staff.getByLabel(label, { exact: true });
    await expect(control).toHaveAttribute('aria-invalid', 'true');
    await expect(control).toBeFocused();
    await expect(control).toHaveAccessibleDescription(message);
    // Said once, at the field.
    await expect(staff.getByText(message)).toHaveCount(1);
    await expectNoHorizontalScroll(page);
    expect(await axeViolations(page)).toEqual([]);
    // Another kind of contact starts without the earlier refusal.
    await staff.getByLabel('Invite by').selectOption('email');
    await expect(staff.getByText(message)).toHaveCount(0);
  });
}

type Management = Data<'/clinics/{clinicId}/management'>;
const MANAGEMENT = /\/api\/v1\/clinics\/[^/]+\/management$/;
const HERE = '01a1ec01-0000-7000-8000-00000000l001';

/** As the server answers someone whose membership covers one location: no clinic-wide ability, their own row in the list. */
async function limited(page: Page, row: Partial<Management['members'][number]>) {
  await mockApi(page, { roles: [row.member_role === 'CLINIC_STAFF' ? 'CLINIC_STAFF' : 'CLINIC_MANAGER'] });
  const read = page.waitForResponse((r) => MANAGEMENT.test(r.url()));
  await page.goto(CLINIC);
  const { data } = (await (await read).json()) as { data: Management };
  const clinic: Management = {
    ...data,
    locations: [...data.locations, { ...data.locations[0], id: '01a1ec01-0000-7000-8000-00000000l002', name: 'Cebu branch', operating_hours: [], services: [] }],
    members: [...data.members, { id: 'm2', user_id: admin.id, name: 'Mara Uy', email: 'mara.uy@example.test', mobile_masked: null, member_role: 'CLINIC_MANAGER', clinic_location_id: HERE, joined_at: '2026-11-18T02:00:00Z', ...row }],
    abilities: { update: false, manage_hours: false, manage_staff: false, manage_doctors: false },
  };
  await page.route(MANAGEMENT, (r) => r.fulfill(answer<Management>(clinic, {})));
  await page.route(MEMBERS, (r) => r.fulfill(answer<Data<'/clinics/{clinicId}/members', 'post'>>(clinic, {})));
  await page.route(LIST, (r) => r.fulfill(answer<Invitation[]>([waiting('dan.lim@example.test')], one)));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Cebu branch' })).toBeVisible();
  return page.getByRole('region', { name: 'Staff', exact: true });
}

test('a manager of one location invites for that location only', async ({ page }) => {
  const bodies = sentBodies(page);
  const staff = await limited(page, {});
  const where = staff.getByLabel('Where they work');
  await expect(where.locator('option')).toHaveText(['Makati branch']);
  await expect(staff.getByRole('list', { name: 'Waiting invitations' })).toContainText('dan.lim@example.test');
  await expect(page.getByText('You can view this clinic.', { exact: false })).toHaveCount(0);
  // Removing people stays as it was: only for the whole clinic.
  await expect(staff.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(await axeViolations(page)).toEqual([]);
  await invite(page, 'eva.go@example.test');
  await expect(staff.getByText(SAVED, { exact: true })).toBeVisible();
  expect(bodies).toEqual([{ email: 'eva.go@example.test', member_role: 'CLINIC_STAFF', clinic_location_id: HERE }]);
});

for (const [who, row] of [
  ['front desk staff of one location', { member_role: 'CLINIC_STAFF' }],
  ['someone who only sees another manager’s row', { user_id: 'u9' }],
] as const) {
  test(`${who} gets no invitation form`, async ({ page }) => {
    const staff = await limited(page, row);
    await expect(staff.getByRole('list', { name: 'Staff members' })).toContainText('Mara Uy');
    await expect(staff.getByRole('button', { name: 'Invite staff member' })).toHaveCount(0);
    await expect(page.getByText('You can view this clinic.', { exact: false })).toBeVisible();
  });
}
