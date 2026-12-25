import { expect, test, type ConsoleMessage, type Page } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll } from './helpers';
import { type Summary, DOCTOR, FULL_NUMBER, P, account, fail, key, mockPayouts, ok, refuse, url, writes, ME, OTHER_USER } from './payouts-mock';

const detail = (p: { id: unknown }) => `/payouts/${String(p.id)}`;
const tag = (p: { id: unknown }) => `₱1,500.00 payout (${String(p.id).slice(-6)})`;
const REASON = 'Amount checked against the statement';

async function openDetail(page: Page, payout: { id: unknown; doctor_name?: unknown }, options: Parameters<typeof mockPayouts>[1] = {}) {
  const state = await mockPayouts(page, options);
  await page.goto(detail(payout));
  await expect(page.getByRole('heading', { level: 1, name: /^Payout / })).toBeVisible({ timeout: 60_000 });
  return state;
}

async function openAccount(page: Page, options: Parameters<typeof mockPayouts>[1] = {}) {
  const state = await mockPayouts(page, options);
  await page.goto(`/payouts/doctors/${DOCTOR}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Doctor payout account' })).toBeVisible({ timeout: 60_000 });
  return state;
}

// ---- pages: smoke, axe, no horizontal scroll (desktop, tablet, mobile projects) ----
for (const p of [
  { path: '/payouts', heading: 'Payouts' },
  { path: detail(P.draft), heading: `Payout ${String(P.draft.id).slice(-6)}` },
  { path: `/payouts/doctors/${DOCTOR}`, heading: 'Doctor payout account' },
]) {
  test.describe(p.path, () => {
    test.beforeEach(async ({ page }) => {
      await mockPayouts(page);
      await page.goto(p.path);
      await expect(page.getByRole('heading', { level: 1, name: p.heading })).toBeVisible({ timeout: 60_000 });
    });

    test('one h1, a skip link and no horizontal scroll', async ({ page }) => {
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expect(page.getByRole('link', { name: 'Skip to content' })).toBeAttached();
      await expectNoHorizontalScroll(page);
    });

    test('has no detectable WCAG 2.2 AA violations', async ({ page }) => {
      expect(await axeViolations(page)).toEqual([]);
    });
  });
}

// ---- navigation gating ----
for (const c of [
  { roles: ['FINANCE_OFFICER'], visible: true }, { roles: ['SUPER_ADMIN'], visible: true }, { roles: ['ADMIN'], visible: true },
  { roles: ['MEDICAL_ADMIN'], visible: false }, { roles: ['SUPPORT_AGENT'], visible: false }, { roles: ['CLINIC_MANAGER'], visible: false }, { roles: ['MODERATOR'], visible: false },
]) {
  test(`Payouts navigation is ${c.visible ? 'shown' : 'hidden'} for ${c.roles[0]}`, async ({ page }) => {
    await mockPayouts(page, { roles: c.roles });
    await page.goto('/reports');
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Payouts' })).toHaveCount(c.visible ? 1 : 0);
  });
}

for (const role of ['ADMIN', 'SUPER_ADMIN']) {
  test(`${role} is read-only: sees payouts but no action buttons`, async ({ page }) => {
    await openDetail(page, P.draft, { roles: [role] });
    await expect(page.getByText('Only finance officers can approve, record or cancel payouts.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Approve|Cancel payout|Record/ })).toHaveCount(0);
    await page.goto(`/payouts/doctors/${DOCTOR}`);
    await expect(page.getByText('Only finance officers can change the account or create payouts.')).toBeVisible();
    await expect(page.getByRole('button', { name: /Verify this account|Save account|Create payout/ })).toHaveCount(0);
  });
}

test('FINANCE_OFFICER sees the approve and cancel buttons on a draft payout', async ({ page }) => {
  await openDetail(page, P.draft, { roles: ['FINANCE_OFFICER'] });
  await expect(page.getByRole('button', { name: /^Approve / })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Cancel / })).toHaveCount(1);
  await expect(page.getByText('Only finance officers can approve, record or cancel payouts.')).toHaveCount(0);
});

// ---- list states ----
test('list shows status, amount, doctor and account, and filters by status', async ({ page }) => {
  await mockPayouts(page);
  await page.goto('/payouts');
  const row = page.getByRole('row', { name: /Payout 0b0001/ });
  await expect(row).toContainText('₱1,500.00', { timeout: 60_000 });
  await expect(row).toContainText('Waiting for approval');
  await expect(row).toContainText('Dr. Ana Reyes');
  await expect(row).toContainText('•••• 4321');
  await page.getByLabel('Status').selectOption('PAID');
  await expect(page.getByRole('link', { name: 'Payout 0b0004' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Payout 0b0001' })).toHaveCount(0);
});

test('list: empty, error with retry, no permission and rate-limited states', async ({ page }) => {
  await mockPayouts(page, { payouts: [] });
  await page.goto('/payouts');
  await expect(page.getByText('No payouts match these filters.')).toBeVisible({ timeout: 60_000 });

  let mode: 'error' | 'forbidden' | 'limited' | 'ok' = 'error';
  await page.route(/\/api\/v1\/admin\/payouts(\?.*)?$/, (r) => {
    if (mode === 'error') return r.fulfill(fail(500, 'SERVER_ERROR', 'boom'));
    if (mode === 'forbidden') return r.fulfill(fail(403, 'FORBIDDEN', 'No.'));
    if (mode === 'limited') return r.fulfill(fail(429, 'RATE_LIMITED', 'Slow down.'));
    return r.fallback();
  });
  await page.getByRole('button', { name: 'Filter payouts' }).click();
  await page.getByLabel('Status').selectOption('DRAFT');
  await expect(page.getByRole('alert').filter({ hasText: 'Something went wrong on our side' })).toBeVisible();
  mode = 'limited';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Too many attempts')).toBeVisible();
  mode = 'forbidden';
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('You do not have permission to see payouts.')).toBeVisible();
  mode = 'ok';
  await page.getByLabel('Status').selectOption('PAID');
  await expect(page.getByText('No payouts match these filters.')).toBeVisible();
});

test('open payout account needs a valid doctor profile ID', async ({ page }) => {
  await mockPayouts(page);
  await page.goto('/payouts');
  await page.getByRole('button', { name: 'Open payout account' }).click();
  await expect(page.getByText('Enter a doctor profile ID first.')).toBeVisible({ timeout: 60_000 });
  await page.getByLabel('Doctor profile ID').fill('not-an-id');
  await page.getByRole('button', { name: 'Open payout account' }).click();
  await expect(page.getByText('Enter the doctor profile ID exactly')).toBeVisible();
  await page.getByLabel('Doctor profile ID').fill(DOCTOR);
  await page.getByRole('button', { name: 'Open payout account' }).click();
  await expect(page).toHaveURL(new RegExp(`/payouts/doctors/${DOCTOR}$`));
});

// ---- detail: who did what ----
test('detail shows who created, approved and paid, and the destination without a full number', async ({ page }) => {
  await openDetail(page, P.paid);
  const main = page.getByRole('main');
  await expect(main).toContainText('Recorded as paid');
  await expect(main).toContainText('₱1,500.00');
  await expect(main).toContainText('150000 minor units, PHP');
  await expect(main).toContainText('BDO-778899');
  await expect(main).toContainText('Created');
  await expect(main).toContainText(OTHER_USER.slice(-6));
  await expect(main).toContainText('c002'); // approver
  await expect(main).toContainText('•••• 4321');
  await expect(main).toContainText('Ana Reyes');
  await expect(page.getByRole('button', { name: /Approve|Record|Cancel payout/ })).toHaveCount(0);
});

// ---- approve ----
test('approve: reason is required, step-up repeats the same key, and approving says no money moved', async ({ page }) => {
  await openDetail(page, P.draft, { stepUpFirst: true });
  const sent = writes(page);
  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await expect(dialog).toContainText('Approving moves no money');
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(dialog.getByText('at least 5 characters')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('6-digit code').fill('123456');
  await stepUp.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('No money has moved')).toBeVisible();
  await expect(page.getByText('Approved, transfer not recorded').first()).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(key(sent[0])).toMatch(/^[0-9a-f-]{36}$/);
  expect(key(sent[1])).toBe(key(sent[0]));
  expect(sent[1].postDataJSON()).toEqual({ reason: REASON, expected_status: 'DRAFT' });
});

test('maker-checker: the creator has no approve button, and a server 403 closes the dialog and changes nothing', async ({ page }) => {
  await openDetail(page, P.mine);
  await expect(page.getByText('Someone else must approve this payout')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Cancel payout: ${tag(P.mine)}` })).toBeVisible();

  // The button can still be offered when the server knows better (an access change, a clinic link): the server decides.
  await page.goto(detail(P.draft));
  await page.route(url.approve, (r) => r.fulfill(fail(403, 'FORBIDDEN', 'You cannot approve this payout.')));
  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(page.getByText('A second person must approve')).toBeVisible();
  await expect(page.getByText('Nothing was changed.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
});

test('approve: payout_account_unverified is explained and nothing changes', async ({ page }) => {
  await openDetail(page, P.draft);
  await page.route(url.approve, (r) => r.fulfill(refuse('payout_account_unverified', 'The doctor\'s payout account has not been verified yet.')));
  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(page.getByText('has not been verified yet. A different finance user must verify it first.')).toBeVisible();
  await expect(page.getByText('Waiting for approval').first()).toBeVisible();
});

// ---- unknown outcome: same key; refusal: new key ----
test('unknown outcome: the retry repeats the same key and body, even after closing the dialog; a refusal then drops the key', async ({ page }) => {
  await openDetail(page, P.draft);
  const sent = writes(page);
  let calls = 0;
  await page.route(url.approve, (r) => (++calls === 1 ? r.abort('connectionreset') : calls === 2 ? r.fulfill(fail(409, 'IDEMPOTENCY_IN_PROGRESS', 'In progress.')) : r.fallback()));

  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  let dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  await expect(dialog.getByLabel('Reason')).toHaveAttribute('readonly', '');
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  // Only the same request can be repeated; Cancel is not offered while the answer is unknown.
  await expect(page.getByRole('button', { name: `Cancel payout: ${tag(P.draft)}` })).toHaveCount(0);
  await expect(page.getByText('No answer to your approval request yet')).toBeVisible();

  await page.getByRole('button', { name: 'Try approval again' }).click();
  dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await expect(dialog.getByLabel('Reason')).toHaveValue(REASON);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog).toContainText('We do not know');
  await expect.poll(() => calls).toBe(2);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('No money has moved')).toBeVisible();
  expect(sent).toHaveLength(3);
  expect(new Set(sent.map(key)).size).toBe(1);
  expect(new Set(sent.map((r) => r.postData())).size).toBe(1);
});

test('after a refusal the next request gets a new key', async ({ page }) => {
  await openDetail(page, P.draft);
  const sent = writes(page);
  let calls = 0;
  await page.route(url.approve, (r) => (++calls === 1 ? r.fulfill(fail(409, 'CONCURRENT_MODIFICATION', 'busy')) : r.fallback()));
  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(dialog.getByText('Another change to this payout or doctor was in progress')).toBeVisible();
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(page.getByText('No money has moved')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(key(sent[1])).not.toBe(key(sent[0]));
});

test('replayed key after an access change: say it may have succeeded and offer no retry', async ({ page }) => {
  await openDetail(page, P.draft);
  await page.route(url.approve, (r) => r.fulfill(fail(403, 'IDEMPOTENCY_AUTHORITY_CHANGED', 'Access changed.')));
  await page.getByRole('button', { name: `Approve ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await dialog.getByLabel('Reason').fill(REASON);
  await dialog.getByRole('button', { name: 'Approve payout' }).click();
  await expect(page.getByText('may have gone through')).toBeVisible();
  await expect(page.getByRole('button', { name: /Try .* again/ })).toHaveCount(0);
});

// ---- mark paid ----
test('mark paid: warns that it records a transfer already made, needs a bank reference and a confirmation', async ({ page }) => {
  await openDetail(page, P.approved);
  const sent = writes(page);
  await page.getByRole('button', { name: `Record as paid: ${tag(P.approved)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Record this payout as paid?' });
  await expect(dialog).toContainText('records a transfer that was already made outside MediConnect');
  await expect(dialog).toContainText('MediConnect does not send money');
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(dialog.getByText('6 to 64 letters, digits or', { exact: false }).last()).toBeVisible();
  await dialog.getByLabel('Bank reference').fill('ab 1');
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Enter the bank');
  await dialog.getByLabel('Bank reference').fill('bdo-556677');
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(dialog.getByText('Confirm that the transfer has already been made.')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await dialog.getByLabel('The transfer has already been made').check();
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(page.getByText('did not send money')).toBeVisible();
  await expect(page.getByText('BDO-556677')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ bank_reference: 'bdo-556677', expected_status: 'APPROVED' });
});

test('mark paid: a reference already used is a field error and the dialog stays open', async ({ page }) => {
  await openDetail(page, P.approved);
  await page.getByRole('button', { name: `Record as paid: ${tag(P.approved)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Record this payout as paid?' });
  await dialog.getByLabel('Bank reference').fill('USED-0001');
  await dialog.getByLabel('The transfer has already been made').check();
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(dialog.getByText('already recorded on another payout')).toBeVisible();
  await expect(dialog).toBeVisible();
});

test('stale account 409 on mark paid shows the safe guidance and does not push to cancel', async ({ page }) => {
  await openDetail(page, P.approved);
  const message = 'The doctor\'s payout account is no longer the one this payout names. Do not make a new transfer yet: first check with the bank whether the transfer to the original account was made. If it was, do not cancel this payout (that would release the money to be paid again): report it so it can be reconciled by hand. If it was not, cancel this payout and make a new one.';
  await page.route(url.markPaid, (r) => r.fulfill(refuse('payout_account_changed', message)));
  await page.getByRole('button', { name: `Record as paid: ${tag(P.approved)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Record this payout as paid?' });
  await dialog.getByLabel('Bank reference').fill('BDO-556677');
  await dialog.getByLabel('The transfer has already been made').check();
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'check with the bank whether the transfer' })).toContainText('do not cancel this payout');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Approved, transfer not recorded').first()).toBeVisible();
  await expect(page.getByText('did not send money')).toHaveCount(0);
});

// ---- cancel ----
test('cancel: an approved payout needs the "no transfer was made" confirmation and a reason', async ({ page }) => {
  await openDetail(page, P.approved);
  const sent = writes(page);
  await page.getByRole('button', { name: `Cancel payout: ${tag(P.approved)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel this payout?' });
  await expect(dialog).toContainText('If the transfer was already made, do not cancel');
  await dialog.getByLabel('Reason').fill('Doctor asked to wait');
  await dialog.getByRole('button', { name: 'Cancel payout' }).click();
  await expect(dialog.getByText('Confirm that no transfer was made for this payout.')).toBeVisible();
  expect(sent).toHaveLength(0);
  await dialog.getByLabel('No transfer was made for this payout.').check();
  await dialog.getByRole('button', { name: 'Cancel payout' }).click();
  await expect(page.getByText('available to the doctor\'s balance again')).toBeVisible();
  expect(sent[0].postDataJSON()).toEqual({ reason: 'Doctor asked to wait', expected_status: 'APPROVED' });
});

test('cancel: a draft needs only a reason', async ({ page }) => {
  await openDetail(page, P.draft);
  await page.getByRole('button', { name: `Cancel payout: ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel this payout?' });
  await expect(dialog.getByRole('checkbox')).toHaveCount(0);
  await dialog.getByLabel('Reason').fill('Wrong amount');
  await dialog.getByRole('button', { name: 'Cancel payout' }).click();
  await expect(page.getByText('Cancelled the')).toBeVisible();
});

test('cancel: a stale page (loaded as DRAFT, now APPROVED) is refused by expected_status, the payout is not cancelled and the page is read again', async ({ page }) => {
  const state = await openDetail(page, P.draft);
  const sent = writes(page);
  // Someone else approved it after this page was read.
  state.payouts = state.payouts.map((row) => (row.id === P.draft.id ? { ...row, status: 'APPROVED', approved_by: OTHER_USER } : row));
  await page.getByRole('button', { name: `Cancel payout: ${tag(P.draft)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancel this payout?' });
  await dialog.getByLabel('Reason').fill('Wrong amount');
  await dialog.getByRole('button', { name: 'Cancel payout' }).click();
  await expect(page.getByText('This payout changed to Approved, transfer not recorded. Review it and try again.')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ reason: 'Wrong amount', expected_status: 'DRAFT' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Read again: it is APPROVED, so a cancel now needs the no-transfer confirmation.
  await expect(page.getByText('Approved, transfer not recorded').first()).toBeVisible();
  expect(state.payouts.find((row) => row.id === P.draft.id)?.status).toBe('APPROVED');
  await page.getByRole('button', { name: `Cancel payout: ${tag(P.draft)}` }).click();
  await expect(page.getByRole('dialog', { name: 'Cancel this payout?' }).getByRole('checkbox')).toHaveCount(1);
});

test('approve and mark paid also send the status the page showed, and a changed status is explained', async ({ page }) => {
  const state = await openDetail(page, P.approved);
  state.payouts = state.payouts.map((row) => (row.id === P.approved.id ? { ...row, status: 'CANCELLED' } : row));
  await page.getByRole('button', { name: `Record as paid: ${tag(P.approved)}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Record this payout as paid?' });
  await dialog.getByLabel('Bank reference').fill('BDO-112233');
  await dialog.getByLabel(/The transfer has already been made/).check();
  await dialog.getByRole('button', { name: 'Record as paid' }).click();
  await expect(page.getByText('This payout changed to Cancelled. Review it and try again.')).toBeVisible();
});

// ---- account: verify ----
test('verify: the second person sees holder name and last four only, and confirms the account id they read', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  const main = page.getByRole('main');
  await expect(main).toContainText('Not verified yet');
  await expect(main).toContainText('₱4,000.00');
  await page.getByRole('button', { name: 'Verify this account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Verify this payout account?' });
  await expect(dialog).toContainText('Ana Reyes');
  await expect(dialog).toContainText('•••• 4321');
  await expect(dialog).toContainText('You see only the holder name and the last four digits');
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(dialog.getByText('at least 5 characters')).toBeVisible();
  await dialog.getByLabel('Reason').fill('Matches the details the doctor sent');
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(dialog.getByText('Confirm that you checked')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
  await dialog.getByLabel(/I checked the holder name/).check();
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(page.getByText('Verified the payout account ending 4321')).toBeVisible();
  await expect(main).toContainText('Verified by a second person');
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ account_id: account().id, reason: 'Matches the details the doctor sent' });
});

test('verify: the person who set the account is told a second person must; a server 403 changes nothing', async ({ page }) => {
  await openAccount(page, { accountState: account({ set_by: ME }) });
  await expect(page.getByText('You set this account, so a different finance user must verify it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Verify this account' })).toHaveCount(0);

  await page.goto(`/payouts/doctors/${DOCTOR}`);
  await page.route(url.account, (r) => (r.request().method() === 'GET' ? r.fulfill(ok<Summary>({
    doctor_profile_id: DOCTOR, account: account(), withdrawable: { amount: 400_000, currency: 'PHP', completed: 400_000, kept: 0 }, minimum_amount: { amount: 50_000, currency: 'PHP' }, hold_days_after_completion: 3, account_change_hold_hours: 24,
  })) : r.fallback()));
  await page.reload();
  await page.getByRole('button', { name: 'Verify this account' }).click();
  await page.route(url.verify, (r) => r.fulfill(fail(403, 'FORBIDDEN', 'No.')));
  const dialog = page.getByRole('dialog', { name: 'Verify this payout account?' });
  await dialog.getByLabel('Reason').fill('Matches the details the doctor sent');
  await dialog.getByLabel(/I checked the holder name/).check();
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(page.getByText('A payout account needs a different person')).toBeVisible();
  await expect(page.getByRole('main')).toContainText('Not verified yet');
});

test('verify: an account changed after it was read is not verified (stale account 409) and is read again', async ({ page }) => {
  const state = await openAccount(page);
  await page.getByRole('button', { name: 'Verify this account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Verify this payout account?' });
  await dialog.getByLabel('Reason').fill('Matches the details the doctor sent');
  await dialog.getByLabel(/I checked the holder name/).check();
  // Someone replaces the account while the verifier is reading it.
  state.account = account({ id: '01a1ef01-0000-7000-8000-0000000ac009', last4: '9999', masked_number: '•••• 9999', account_name: 'Someone Else' });
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(page.getByText('nothing was verified')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('•••• 9999');
  await expect(page.getByRole('main')).toContainText('Not verified yet');
});

// ---- account: set / replace; the number never lingers ----
async function fillAccount(page: Page, number = FULL_NUMBER) {
  const form = page.getByRole('form', { name: 'Set or replace the payout account' });
  await form.getByLabel('Bank or e-wallet code').fill('BPI');
  await form.getByLabel('Account holder name').fill('Ana Reyes');
  await form.getByLabel('Account number').fill(number);
  await form.getByLabel('Reason').fill('Doctor sent new bank details');
  return form;
}

function watch(page: Page) {
  const messages: string[] = [];
  page.on('console', (m: ConsoleMessage) => messages.push(m.text()));
  page.on('pageerror', (e) => messages.push(e.message));
  return messages;
}

test('set account: the number is cleared after submit and appears nowhere on the page, in storage, the URL or the console', async ({ page }) => {
  const messages = watch(page);
  await openAccount(page);
  const sent = writes(page);
  const form = await fillAccount(page, '0012 3456-7890 1234');
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByText('Saved the payout account ending 1234')).toBeVisible();
  await expect(form.getByLabel('Account number')).toHaveValue('');
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toMatchObject({ method: 'BANK', bank_code: 'BPI', account_name: 'Ana Reyes', account_number: FULL_NUMBER, reason: 'Doctor sent new bank details' });

  const html = await page.content();
  expect(html).not.toContain(FULL_NUMBER);
  expect(html).not.toContain('0012 3456');
  expect(page.url()).not.toContain('0012');
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie);
  expect(stored).not.toContain('00123456');
  expect(messages.join('\n')).not.toContain('00123456');
  await expect(page.getByRole('main')).toContainText('•••• 1234');
});

test('set account: invalid input is refused before anything is sent, and a number in the reason is refused', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  const form = page.getByRole('form', { name: 'Set or replace the payout account' });
  await form.getByRole('button', { name: 'Save account' }).click();
  for (const text of ['Enter the bank or e-wallet code.', 'Enter the account holder name.', 'Enter 8 to 20 digits.', 'Give a reason of at least 5 characters.']) await expect(form.getByText(text)).toBeVisible();
  await form.getByLabel('Bank or e-wallet code').fill('BPI');
  await form.getByLabel('Account holder name').fill('Ana Reyes');
  await form.getByLabel('Account number').fill('12ab');
  await form.getByLabel('Reason').fill(`New number ${FULL_NUMBER}`);
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(form.getByText('Enter 8 to 20 digits.')).toBeVisible();
  await expect(form.getByText('Do not put an account number in the reason.')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
});

test('set account: an unknown outcome retries the same key and body without showing the number', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  let calls = 0;
  await page.route(url.account, (r) => (r.request().method() === 'PUT' && ++calls === 1 ? r.abort('connectionreset') : r.fallback()));
  const form = await fillAccount(page);
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(form).toContainText('We do not know if this change was saved');
  await expect(form.getByLabel('Account number')).toHaveValue('');
  await expect(form.getByLabel('Account number')).toHaveAttribute('readonly', '');
  expect(await page.content()).not.toContain(FULL_NUMBER);
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Saved the payout account ending 1234')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(key(sent[1])).toBe(key(sent[0]));
  expect(sent[1].postData()).toBe(sent[0].postData());
});

test('set account: open_payout 409 shows the safe guidance and nothing changes', async ({ page }) => {
  await openAccount(page);
  const message = 'An approved payout is waiting to be paid to the current account. If no transfer was made, cancel that payout first. If the transfer was made, record it as paid. Then change the account.';
  await page.route(url.account, (r) => (r.request().method() === 'PUT' ? r.fulfill(refuse('open_payout', message)) : r.fallback()));
  const form = await fillAccount(page);
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'If the transfer was made, record it as paid' })).toBeVisible();
  expect(await page.content()).not.toContain(FULL_NUMBER);
});

test('set account: a number used by another doctor is a field error and the number must be entered again', async ({ page }) => {
  await openAccount(page);
  await page.route(url.account, (r) => (r.request().method() === 'PUT'
    ? r.fulfill(fail(422, 'VALIDATION_FAILED', 'Validation failed.', { reason_code: 'account_in_use', errors: { account_number: ['This account is already in use for another doctor.'] } }))
    : r.fallback()));
  const form = await fillAccount(page);
  await form.getByRole('button', { name: 'Save account' }).click();
  await expect(form.getByText('already in use for another doctor. Enter the number again.')).toBeVisible();
  await expect(form.getByLabel('Account number')).toHaveValue('');
});

// ---- create a payout ----
test('create payout: refuses amounts above the withdrawable balance or below the minimum on the client', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  const form = page.getByRole('form', { name: 'Create a payout' });
  await expect(form).toContainText('Available now: ₱4,000.00');
  await expect(form).toContainText('Smallest payout: ₱500.00');
  await form.getByLabel(/Amount/).fill('4000.01');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form.getByText('more than the ₱4,000.00 that can be paid out now')).toBeVisible();
  await form.getByLabel(/Amount/).fill('499.99');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form.getByText('The smallest payout is ₱500.00.')).toBeVisible();
  await form.getByLabel(/Amount/).fill('abc');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form.getByText('Enter an amount in pesos')).toBeVisible();
  expect(sent).toHaveLength(0);
  expect(await axeViolations(page)).toEqual([]);
});

test('create payout: commas are thousands separators only; "1500,50" is refused, not read as ₱150,050', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  const form = page.getByRole('form', { name: 'Create a payout' });
  await form.getByLabel(/Amount/).fill('1500,50');
  await expect(form).not.toContainText('Will be recorded as');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form.getByText('Enter an amount in pesos')).toBeVisible();
  expect(sent).toHaveLength(0);
  await form.getByLabel(/Amount/).fill('1,500.50');
  await expect(form).toContainText('Will be recorded as ₱1,500.50.');
});

test('create payout: a failed re-read keeps the forms and the held request (same key on retry)', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  let creates = 0;
  await page.route(url.create, (r) => (r.request().method() === 'POST' && ++creates === 1 ? r.abort('connectionreset') : r.fallback()));
  const form = page.getByRole('form', { name: 'Create a payout' });
  await form.getByLabel(/Amount/).fill('1000');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form).toContainText('We do not know if the payout was created');

  // Another action succeeds, and the read that follows it fails.
  let failReads = true;
  await page.route(url.account, (r) => (r.request().method() === 'GET' && failReads ? r.abort('connectionreset') : r.fallback()));
  const set = page.getByRole('form', { name: 'Set or replace the payout account' });
  await set.getByLabel('Bank or e-wallet code').fill('BDO');
  await set.getByLabel('Account holder name').fill('Ana Reyes');
  await set.getByLabel('Account number').fill('0012345678901235');
  await set.getByLabel('Reason').fill('Doctor sent new details');
  await set.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByText('could not be read again just now')).toBeVisible();
  await expect(form).toContainText('We do not know if the payout was created');

  failReads = false;
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Created a draft payout of ₱1,000.00')).toBeVisible();
  const creatingSends = sent.filter((r) => r.url().endsWith('/admin/payouts'));
  expect(creatingSends).toHaveLength(2);
  expect(key(creatingSends[1])).toBe(key(creatingSends[0]));
});

test('verify: "Close and check" after an unknown outcome reads the account again', async ({ page }) => {
  await openAccount(page);
  await page.route(url.verify, (r) => r.abort('connectionreset'));
  await page.getByRole('button', { name: 'Verify this account' }).click();
  const dialog = page.getByRole('dialog', { name: 'Verify this payout account?' });
  await dialog.getByLabel('Reason').fill('Matches the details the doctor sent');
  await dialog.getByLabel(/I checked the holder name/).check();
  await dialog.getByRole('button', { name: 'Verify account' }).click();
  await expect(dialog).toContainText('We do not know if your request went through');
  const reread = page.waitForRequest((r) => r.method() === 'GET' && url.account.test(r.url()));
  await dialog.getByRole('button', { name: 'Close and check' }).click();
  await reread;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Dropped the request with no answer')).toBeVisible();
});

test('create payout: sends integer minor units, then links to the draft', async ({ page }) => {
  await openAccount(page, { stepUpFirst: true });
  const sent = writes(page);
  const form = page.getByRole('form', { name: 'Create a payout' });
  await form.getByLabel(/Amount/).fill('1,234.5');
  await expect(form).toContainText('Will be recorded as ₱1,234.50.');
  await form.getByRole('button', { name: 'Create payout' }).click();
  const stepUp = page.getByRole('dialog', { name: 'Confirm it is you' });
  await stepUp.getByLabel('6-digit code').fill('123456');
  await stepUp.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('Created a draft payout of ₱1,234.50')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Open payout/ })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(key(sent[1])).toBe(key(sent[0]));
  expect(sent[1].postDataJSON()).toEqual({ doctor_profile_id: DOCTOR, amount: 123_450 });
});

test('create payout: the server decides. A stale balance gets exceeds_withdrawable as a field error and the balance is read again', async ({ page }) => {
  const state = await openAccount(page);
  const form = page.getByRole('form', { name: 'Create a payout' });
  state.withdrawable = 100_000; // a refund landed after the page was read
  await form.getByLabel(/Amount/).fill('3000');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form.getByText('more than the doctor can be paid now')).toBeVisible();
  await expect(form).toContainText('Available now: ₱1,000.00');
});

test('create payout: unverified account 409 is explained', async ({ page }) => {
  await openAccount(page);
  await page.route(url.create, (r) => (r.request().method() === 'POST' ? r.fulfill(refuse('payout_account_unverified', 'not verified')) : r.fallback()));
  const form = page.getByRole('form', { name: 'Create a payout' });
  await form.getByLabel(/Amount/).fill('1000');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(page.getByText('has not been verified yet. A different finance user must verify it first.')).toBeVisible();
});

test('create payout: unknown outcome repeats the same key and amount, so only one payout results', async ({ page }) => {
  await openAccount(page);
  const sent = writes(page);
  let calls = 0;
  await page.route(url.create, (r) => (r.request().method() === 'POST' && ++calls === 1 ? r.fulfill(fail(503, 'SERVER_ERROR', 'down')) : r.fallback()));
  const form = page.getByRole('form', { name: 'Create a payout' });
  await form.getByLabel(/Amount/).fill('1000');
  await form.getByRole('button', { name: 'Create payout' }).click();
  await expect(form).toContainText('We do not know if the payout was created');
  await expect(form.getByLabel(/Amount/)).toHaveAttribute('readonly', '');
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('Created a draft payout of ₱1,000.00')).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(key(sent[1])).toBe(key(sent[0]));
  expect(sent[1].postData()).toBe(sent[0].postData());
});

test('account page: no account, not found and no permission states', async ({ page }) => {
  await openAccount(page, { accountState: null });
  await expect(page.getByText('No payout account is set for this doctor.')).toBeVisible();
  await page.goto('/payouts/doctors/not-a-doctor');
  await expect(page.getByText('This doctor was not found.')).toBeVisible();
  await page.route(url.account, (r) => r.fulfill(fail(403, 'FORBIDDEN', 'No.')));
  await page.goto(`/payouts/doctors/${DOCTOR}`);
  await expect(page.getByText('You do not have permission to see payout accounts.')).toBeVisible();
});

test('keyboard: a dialog opens from the keyboard, traps focus and closes with Escape', async ({ page }) => {
  await openDetail(page, P.draft);
  const approve = page.getByRole('button', { name: `Approve ${tag(P.draft)}` });
  await approve.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Approve this payout?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Reason')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
