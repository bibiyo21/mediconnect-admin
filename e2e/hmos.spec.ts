import { expect, test, type Page, type Request } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';
import { type AdminHmo, type Data, type HmoSubmission, type Nullable, type Schema } from '../tests/contract';

const HMO = '01a1ee02-0000-7000-8000-000000000001';
const OTHER = '01a1ee02-0000-7000-8000-000000000002';
const ACC = '01a1ee02-0000-7000-8000-0000000000a1';
const CLINIC = '01a1ee02-0000-7000-8000-0000000000c1';
const LOCATION = '01a1ec01-0000-7000-8000-00000000l001';

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/** A made-up success, with its type: `ok<Data<'/path'>>(...)`. */
const ok = <T = never,>(data: NoInfer<T>, meta: object = { page: 1, per_page: 25, total: 1, last_page: 1 }) => json(200, { success: true, data, meta, message: null });

type Accreditation = Data<'/admin/hmo-reviews/accreditations/{id}'>;
type Check = Data<'/hmos/coverage-checks'>[number];
type Management = Data<'/clinics/{clinicId}/management'>;
type Assignments = Data<'/clinics/{clinicId}/doctor-assignments'>;
type Listed = Nullable<Schema<'HmoResource'>, 'redirected_from'>; // GET /hmos is documented as unknown[]; each row is this resource
type Plans = Data<'/hmos/{id}/plans'>;

// Synthetic data only.
const hmo: AdminHmo = {
  id: HMO, canonical_name: 'Example Health', legal_name: 'Example Health Inc.', slug: 'example-health', organization_type: 'HMO', ic_license_number: null, regulatory_status: 'UNKNOWN',
  verification_status: 'VERIFIED', source_reference: 'Synthetic list', source_date: null, verified_at: null, is_active: true, status: 'ACTIVE', merged_into_hmo_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
};
const accreditation: Accreditation = {
  id: ACC, clinic_id: CLINIC, clinic_name: 'Example Clinic', location_name: 'Main branch', rejection_reason: null, hmo: { id: HMO, name: 'Example Health', regulator_not_listed: false }, clinic_location_id: LOCATION, accreditation_reference: 'REF-1', effective_from: '2026-12-01', effective_until: null,
  verification_status: 'PENDING', documents: [{ id: 'doc1', document_type: 'ACCREDITATION_LETTER', scan_status: 'CLEAN', approved: false }], history: [{ from: null, to: 'PENDING', actor_id: null, reason: null, occurred_at: '2026-12-01T02:00:00Z' }],
};
const check: Check = {
  id: '01a1ee02-0000-7000-8000-0000000000d1', status: 'PENDING', appointment: { id: 'a1', reference_code: 'MC-TEST-1', starts_at: '2027-01-12T02:00:00Z' }, walk_in: null,
  patient: { first_name: 'Test', last_name: 'Patient' }, hmo_name: 'Example Health', plan_name: null, membership_number_masked: '••••1234', loa_required: false, checked_at: null, self_pay_consented: false, created_at: '2026-12-20T02:00:00Z', blocking_reason: null,
};

const management: Management = {
  id: CLINIC, name: 'Example Clinic', slug: 'example-clinic', description: null, status: 'ACTIVE', organization: { id: 'o1', name: 'Example Group', legal_name: null, organization_type: 'CLINIC_GROUP' },
  locations: [{ id: LOCATION, name: 'Main branch', address_line1: '1 Test St', address_line2: null, barangay: null, city: 'Makati', province: null, postal_code: null, latitude: null, longitude: null, timezone: 'Asia/Manila', phone: null, hospital_name: null, status: 'ACTIVE', operating_hours: [], services: [] }],
  holidays: [], members: [], abilities: { update: true, manage_hours: true, manage_staff: true, manage_doctors: true },
};
const assignments: Assignments = [{ id: 'as1', status: 'ACTIVE', doctor_profile_id: 'd1', doctor_display_name: 'Dr. Example', clinic_id: CLINIC, clinic_name: 'Example Clinic', clinic_location_id: LOCATION, location_name: 'Main branch', location_city: 'Makati', effective_from: '2026-12-01T02:00:00Z', effective_until: null, end_reason: null, requested_at: '2026-12-01T02:00:00Z' }];
const listed = (id: string, name: string): Listed => ({ id, name, organization_type: 'HMO', regulator_not_listed: false, redirected_from: null });

const acceptance: Data<'/doctors/{doctorId}/accepted-hmos', 'post'> = {
  id: '01a1ee02-0000-7000-8000-0000000000f1', doctor_id: 'd1', hmo: { id: HMO, name: 'Example Health', regulator_not_listed: false }, plan: null, consultation_type: 'IN_PERSON', clinic_location_id: LOCATION,
  doctor_name: 'Dr. Example', clinic_name: 'Example Clinic', location_name: 'Main branch', verification_status: 'PENDING', effective_from: '2026-12-01', effective_until: null, expired: false, loa_required: null, review_note: null,
};

const aPlan = (over: Partial<Plans[number]> = {}): Plans[number] => ({
  id: 'p1', hmo_id: HMO, name: 'Gold', code: null, category: null, coverage_type: null, effective_from: null, effective_until: null, consultation_limit: null, copay_rule: null,
  loa_required: null, eligibility_notes: null, verification_status: 'VERIFIED', benefits: [], ...over,
});

async function mockHmo(page: Page, roles = ['ADMIN']) {
  await mockApi(page, { roles });
  await page.route(/\/api\/v1\/admin\/hmos(\?.*)?$/, (r) => r.fulfill(ok<AdminHmo[]>([hmo])));
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+$/, (r) => r.fulfill(ok<AdminHmo>(hmo)));
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+\/plans$/, (r) => r.fulfill(ok<Data<'/admin/hmos/{id}/plans'>>([])));
  await page.route(/\/api\/v1\/admin\/hmos\/submissions(\?.*)?$/, (r) => r.fulfill(ok<HmoSubmission[]>([{
    id: 's1', submitted_name: 'Exmple Helth', normalized_name: 'exmple helth', status: 'PENDING_REVIEW', submitter_count: 2, resolved_hmo: null,
    candidates: [{ hmo_id: HMO, name: 'Example Health', level: 4, score: 0.8, band: 'POSSIBLE', reason: 'name_similarity', regulator_not_listed: false }], reviewed_by: null, reviewed_at: null, created_at: '2026-12-01T00:00:00Z',
  }])));
  await page.route(/\/api\/v1\/admin\/hmos\/duplicates(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/hmos/duplicates'>>([{
    id: 'dup1', source: { id: HMO, name: 'Example Health', verification_status: 'VERIFIED', merged: false }, candidate: { id: OTHER, name: 'Example Healthcare', verification_status: 'UNVERIFIED', merged: false },
    similarity_score: 0.82, match_reason: 'name_similarity', relationship_type: 'UNKNOWN', review_status: 'OPEN', reviewed_at: null, created_at: '2026-12-01T00:00:00Z',
  }])));
  await page.route(/\/api\/v1\/hmos(\?.*)?$/, (r) => r.fulfill(ok<Listed[]>([listed(HMO, 'Example Health')])));
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/hmo-reviews/accreditations'>>([accreditation])));
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations\/[0-9a-f-]+$/, (r) => r.fulfill(ok<Accreditation>(accreditation)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/locations\/[^/]+\/hmo-accreditations$/, (r) => r.fulfill(ok<Data<'/clinics/{clinicId}/locations/{locationId}/hmo-accreditations'>>([accreditation])));
  await page.route(/\/api\/v1\/hmos\/coverage-checks(\?.*)?$/, (r) => r.fulfill(ok<Check[]>([check])));
}

async function clean(page: Page) {
  // Scrolled to the top: otherwise the sticky header can lie over half of a field, which axe reads as a small target.
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await axeViolations(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
}

for (const [path, heading] of [
  ['/hmos', 'HMO directory'],
  [`/hmos/${HMO}`, 'Example Health'],
  ['/hmos/submissions', 'HMO submissions'],
  ['/hmos/duplicates', 'Possible duplicates'],
  ['/hmo-reviews', 'HMO reviews'],
  [`/hmo-reviews/accreditations/${ACC}`, 'Example Health accreditation'],
]) {
  test(`${path.replace(/[0-9a-f-]{36}/, ':id')} loads without violations`, async ({ page }) => {
    await mockHmo(page);
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole('status').filter({ hasText: 'Loading' })).toHaveCount(0);
    await clean(page);
  });
}

test('clinic accreditation page: submit needs an HMO and a start date', async ({ page }) => {
  await mockHmo(page, ['CLINIC_MANAGER']);
  await page.goto(`/clinics/${CLINIC}/accreditations`);
  await page.getByRole('button', { name: 'Submit for verification' }).click({ timeout: 60_000 });
  await expect(page.getByText('Choose the HMO.')).toBeVisible();
  await expect(page.getByText('Enter the start date.')).toBeVisible();
  await clean(page);
});

test('clinic manager submits an in-person HMO acceptance for a doctor', async ({ page }) => {
  await mockHmo(page, ['CLINIC_MANAGER']);
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(ok<Management>(management)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/doctor-assignments$/, (r) => r.fulfill(ok<Assignments>(assignments)));
  await page.route(/\/api\/v1\/doctors\/d1\/accepted-hmos\/records$/, (r) => r.fulfill(ok<Data<'/doctors/{doctorId}/accepted-hmos/records'>>([])));
  await page.route(/\/api\/v1\/hmos\/[0-9a-f-]+\/plans$/, (r) => r.fulfill(ok<Plans>([])));
  const sent: Request[] = [];
  await page.route(/\/api\/v1\/doctors\/d1\/accepted-hmos$/, (r) => { sent.push(r.request()); return r.fulfill(json(201, { success: true, data: acceptance, message: null })); });
  await page.goto(`/clinics/${CLINIC}/accreditations`);
  const form = page.getByRole('form', { name: 'Add an accepted HMO' });
  await form.getByRole('button', { name: 'Submit acceptance' }).click({ timeout: 60_000 });
  await expect(form.getByText('Choose the accepted HMO.')).toBeVisible();
  await form.getByLabel('Accepted HMO', { exact: true }).selectOption(HMO);
  await form.getByLabel('Accepted from').fill('2026-12-01');
  await clean(page);
  await form.getByRole('button', { name: 'Submit acceptance' }).click();
  await expect(page.getByText('Patients see it after MediConnect verifies it.')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].postDataJSON()).toEqual({ hmo_id: HMO, hmo_plan_id: null, consultation_type: 'IN_PERSON', clinic_location_id: LOCATION, effective_from: '2026-12-01', effective_until: null, loa_required: null });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('coverage answer sends the visit time; a moved visit is refused and the list is read again', async ({ page }) => {
  await mockHmo(page, ['CLINIC_STAFF']);
  const sent: Request[] = [];
  await page.route(/\/api\/v1\/hmos\/coverage-checks\/[0-9a-f-]+$/, (r) => {
    sent.push(r.request());
    return r.fulfill(json(409, { success: false, message: 'This visit was moved. Check the new date with the HMO and answer again.', errors: {}, code: 'INVALID_STATE_TRANSITION', request_id: null }));
  });
  await page.goto('/coverage-checks');
  await page.getByRole('button', { name: 'Record answer for Visit MC-TEST-1' }).click({ timeout: 60_000 });
  await expect(page.getByText('••••1234')).toBeVisible();
  const form = page.getByRole('form', { name: 'Answer for Visit MC-TEST-1' });
  await form.getByLabel('What the HMO said').selectOption('REJECTED');
  await expect(form).toContainText('The visit stays booked');
  await clean(page);
  await form.getByRole('button', { name: 'Record answer' }).click();

  await expect(page.getByText('was not changed: This visit was moved')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].method()).toBe('PATCH');
  expect(sent[0].postDataJSON()).toEqual({ status: 'REJECTED', expected_starts_at: check.appointment!.starts_at, loa_reference: null, notes: null });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('merge goes to the organization shown, even after another search (step-up, reason, same key on retry)', async ({ page }) => {
  await mockHmo(page);
  await page.route(/\/api\/v1\/hmos(\?.*)?$/, (r) => r.fulfill(ok<Listed[]>(new URL(r.request().url()).searchParams.get('q') ? [] : [listed(OTHER, 'Alpha Health')])));
  const sent: Request[] = [];
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+\/merge$/, (r) => {
    sent.push(r.request());
    if (sent.length === 1) return r.fulfill(json(401, { success: false, message: 'Confirm it is you.', errors: {}, code: 'STEP_UP_REQUIRED', request_id: null }));
    if (sent.length === 2) return r.fulfill(json(409, { success: false, message: 'Still being processed.', errors: {}, code: 'IDEMPOTENCY_IN_PROGRESS', request_id: null }));
    return r.fulfill(ok<Data<'/admin/hmos/{id}/merge', 'post'>>({ merge_id: 'm1', source_hmo_id: HMO, destination_hmo_id: OTHER, moved_counts: { hmo_plans: 1, skipped_hmo_memberships: 2, replaced_hmo_doctor_acceptance: 1, lapsed_replaced_by_waiting_request: 1 } }));
  });
  await page.goto(`/hmos/${HMO}`);
  await page.getByRole('button', { name: 'Merge into another organization' }).click({ timeout: 60_000 });
  const form = page.getByRole('form', { name: 'Merge Example Health' });
  await form.getByLabel('Merge into', { exact: true }).selectOption(OTHER);
  await form.getByLabel('Search by name (Merge into)').fill('beta');
  await expect(form.getByLabel('Merge into', { exact: true })).toHaveValue(OTHER);
  await expect(form).toContainText('moves into Alpha Health');

  await form.getByLabel('Reason').fill('dup');
  await form.getByRole('button', { name: 'Merge organizations' }).click();
  await expect(form).toContainText('at least 10 characters');
  expect(sent).toHaveLength(0);

  await form.getByLabel('Reason').fill('Same company, listed twice');
  await form.getByRole('button', { name: 'Merge organizations' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('123456');
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByText('The organizations were merged.', { exact: false })).toBeVisible();
  await expect(page.getByText('2 patient cards', { exact: false })).toBeVisible();
  await expect(page.getByText('1 doctor acceptance', { exact: false })).toBeVisible();
  await expect(page.getByText('That request still needs review', { exact: false })).toBeVisible();
  await clean(page);

  expect(sent).toHaveLength(3);
  for (const request of sent) expect(request.postDataJSON()).toEqual({ destination_hmo_id: OTHER, reason: 'Same company, listed twice' });
  expect(new Set(sent.map((r) => r.headers()['idempotency-key'])).size).toBe(1);
});

test('an accreditation that is already on record is explained', async ({ page }) => {
  await mockHmo(page, ['CLINIC_MANAGER']);
  await page.route(/\/api\/v1\/clinics\/[^/]+\/locations\/[^/]+\/hmo-accreditations$/, (r) => r.request().method() === 'POST'
    ? r.fulfill(json(409, { success: false, message: 'server words', errors: {}, code: 'INVALID_STATE_TRANSITION', reason_code: 'accreditation_exists', request_id: null }))
    : r.fulfill(ok<Data<'/admin/hmo-reviews/accreditations'>>([accreditation])));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(ok<Management>(management)));
  await page.goto(`/clinics/${CLINIC}/accreditations`);
  const form = page.getByRole('form', { name: 'Submit an accreditation' });
  await form.getByLabel('HMO', { exact: true }).selectOption(HMO, { timeout: 60_000 });
  await form.getByLabel('Valid from').fill('2027-01-01');
  await form.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(form).toContainText('already on record or waiting for review');
  await clean(page);
});

test('a coverage answer still in progress is not reported as refused', async ({ page }) => {
  await mockHmo(page, ['CLINIC_STAFF']);
  await page.route(/\/api\/v1\/hmos\/coverage-checks\/[0-9a-f-]+$/, (r) =>
    r.fulfill(json(409, { success: false, message: 'Still being processed.', errors: {}, code: 'IDEMPOTENCY_IN_PROGRESS', request_id: null })));
  await page.goto('/coverage-checks');
  await page.getByRole('button', { name: 'Record answer for Visit MC-TEST-1' }).click({ timeout: 60_000 });
  const form = page.getByRole('form', { name: 'Answer for Visit MC-TEST-1' });
  await form.getByLabel('What the HMO said').selectOption('REJECTED');
  await form.getByRole('button', { name: 'Record answer' }).click();
  await expect(form).toContainText('We do not know if this went through');
  await expect(page.getByText('was not changed')).toHaveCount(0);
});

test('editing a plan sends only the edited field', async ({ page }) => {
  await mockHmo(page);
  const plan = aPlan();
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+\/plans$/, (r) => r.fulfill(ok<Data<'/admin/hmos/{id}/plans'>>([plan])));
  const sent: Request[] = [];
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+\/plans\/p1$/, (r) => { sent.push(r.request()); return r.fulfill(ok<Data<'/admin/hmos/{id}/plans/{planId}', 'patch'>>(plan)); });
  await page.goto(`/hmos/${HMO}`);
  await page.getByRole('button', { name: 'Edit plan Gold' }).click({ timeout: 60_000 });
  const form = page.getByRole('form', { name: 'Edit plan Gold' });
  await form.getByLabel('Co-pay rule (optional)').fill('10 percent');
  await form.getByRole('button', { name: 'Save plan' }).click();
  await expect(page.getByText('Saved the plan Gold.')).toBeVisible();
  expect(sent[0].postDataJSON()).toEqual({ copay_rule: '10 percent' });
});

test('rejecting needs a reason; a clean document downloads', async ({ page }) => {
  await mockHmo(page);
  await page.route(/\/documents\/doc1\/file$/, (r) => r.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4' }));
  await page.goto(`/hmo-reviews/accreditations/${ACC}`);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download document 1' }).click({ timeout: 60_000 });
  expect((await download).suggestedFilename()).toBe('accreditation-doc1.pdf');
  await page.getByRole('button', { name: 'Reject Example Health accreditation' }).click();
  await page.getByRole('button', { name: 'Confirm rejection' }).click();
  await expect(page.getByText('Give a reason of at least 3 characters.')).toBeVisible();
});

test('clinic staff see no HMO directory or review links', async ({ page }) => {
  await mockHmo(page, ['CLINIC_STAFF']);
  await page.goto('/coverage-checks');
  await expect(page.getByRole('heading', { level: 1, name: 'Coverage checks' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('a[href="/hmos"], a[href="/hmo-reviews"]')).toHaveCount(0);
});

const BATCH = '01a1ee02-0000-7000-8000-0000000000e1';
const batch: Data<'/admin/hmos/imports/{id}'> = {
  id: BATCH, source: { name: 'Example register', type: 'REGULATOR_REGISTER', url: null }, publication_date: '2026-12-01', sha256: 'x', status: 'IN_REVIEW',
  counts: { new: 1, changed: 0, unchanged: 0, removed: 0, invalid: 0 }, retrieved_at: '2026-12-20T02:00:00Z', applied_at: null,
};
const record: Data<'/admin/hmos/imports/{id}/records'>[number] = {
  id: '01a1ee02-0000-7000-8000-0000000000f1', row_number: 1, diff_type: 'NEW', proposed: { name: 'Sample Care', legal_name: 'Sample Care Inc.', license_number: 'TEST-CA-1' },
  current: null, validation_errors: [], review_decision: 'PENDING',
};

async function mockImports(page: Page) {
  await mockHmo(page);
  await page.route(/\/api\/v1\/admin\/hmos\/imports(\?.*)?$/, (r) => r.fulfill(r.request().method() === 'POST'
    ? json(201, { success: true, data: batch satisfies Data<'/admin/hmos/imports', 'post'>, message: null })
    : ok<Data<'/admin/hmos/imports'>>([batch])));
  await page.route(/\/api\/v1\/admin\/hmos\/imports\/[0-9a-f-]+$/, (r) => r.fulfill(ok<Data<'/admin/hmos/imports/{id}'>>(batch)));
  await page.route(/\/api\/v1\/admin\/hmos\/imports\/[0-9a-f-]+\/records(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/hmos/imports/{id}/records'>>([record])));
}

test('register upload: needs a file and a date, then opens the staged import', async ({ page }) => {
  await mockImports(page);
  await page.goto('/hmos/imports');
  await page.getByRole('button', { name: 'Upload and compare' }).click({ timeout: 60_000 });
  await expect(page.getByText('Choose a CSV file.')).toBeVisible();
  await clean(page);
  await page.getByLabel('CSV file').setInputFiles({ name: 'register.csv', mimeType: 'text/csv', buffer: Buffer.from('legal_name\nSample Care Inc.\n') });
  await page.getByLabel('Publication date').fill('2026-12-01');
  await page.getByRole('button', { name: 'Upload and compare' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Review import' })).toBeVisible({ timeout: 60_000 });
});

test('register review: a changed organization is refused, read again and approved at its new version', async ({ page }) => {
  await mockImports(page);
  let version = 'a'.repeat(64);
  const changed = (): typeof record => ({
    ...record, diff_type: 'CHANGED',
    current: { id: BATCH, name: 'Sample Care', legal_name: 'Sample Care Inc.', license_number: null, regulatory_status: 'UNKNOWN', verification_status: 'VERIFIED', status: 'ACTIVE', version },
  });
  const sent: Request[] = [];
  await page.route(/\/records(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/hmos/imports/{id}/records'>>([changed()])));
  await page.route(/\/decision$/, (r) => {
    sent.push(r.request());
    if (sent.length > 1) return r.fulfill(ok<Data<'/admin/hmos/imports/{id}/records/{recordId}/decision', 'post'>>({ ...changed(), review_decision: 'APPROVE' }));
    version = 'b'.repeat(64);
    return r.fulfill(json(409, { success: false, message: 'The organization changed after you loaded this row. Load it again and decide.', errors: {}, code: 'INVALID_STATE_TRANSITION', reason_code: 'organization_changed', request_id: null }));
  });
  await page.goto(`/hmos/imports/${BATCH}`);
  const approve = page.getByRole('button', { name: 'Approve' });
  const reread = page.waitForResponse(/\/records\?/);
  await approve.click({ timeout: 60_000 });
  await expect(page.getByText('The import has been read again.')).toBeVisible();
  await reread;
  await clean(page);
  await approve.click();
  await expect(approve).toHaveAttribute('aria-pressed', 'true');
  expect(sent.map((r) => r.postDataJSON().organization_version)).toEqual(['a'.repeat(64), 'b'.repeat(64)]);
});

test('register review: decide a row, then apply with step-up', async ({ page }) => {
  await mockImports(page);
  const sent: Request[] = [];
  await page.route(/\/decision$/, (r) => { sent.push(r.request()); return r.fulfill(ok<Data<'/admin/hmos/imports/{id}/records/{recordId}/decision', 'post'>>({ ...record, review_decision: 'APPROVE' })); });
  await page.route(/\/apply$/, (r) => {
    sent.push(r.request());
    return r.fulfill(sent.length === 2
      ? json(401, { success: false, message: 'Confirm it is you.', errors: {}, code: 'STEP_UP_REQUIRED', request_id: null })
      : ok<Data<'/admin/hmos/imports/{id}/apply', 'post'>>({ ...batch, status: 'APPLIED' }));
  });
  await page.goto(`/hmos/imports/${BATCH}`);
  await page.getByRole('button', { name: 'Approve' }).click({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveAttribute('aria-pressed', 'true');
  await clean(page);
  expect(sent[0].postDataJSON()).toEqual({ decision: 'APPROVE' });

  await page.getByRole('button', { name: 'Apply import' }).click();
  await page.getByRole('button', { name: 'Apply approved rows' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('123456');
  await dialog.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText('The import was applied.')).toBeVisible();
  expect(sent).toHaveLength(3);
  expect(sent[1].headers()['idempotency-key']).toBe(sent[2].headers()['idempotency-key']);
});

test('an HMO the regulator does not list is flagged to the reviewer and in the clinic picker (D-1)', async ({ page }) => {
  await mockHmo(page);
  const flagged: Accreditation = { ...accreditation, hmo: { ...accreditation.hmo, regulator_not_listed: true } };
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/hmo-reviews/accreditations'>>([flagged])));
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations\/[0-9a-f-]+$/, (r) => r.fulfill(ok<Accreditation>(flagged)));
  await page.route(/\/api\/v1\/hmos(\?.*)?$/, (r) => r.fulfill(ok<Listed[]>([{ ...listed(HMO, 'Example Health'), regulator_not_listed: true }])));
  for (const path of ['/hmo-reviews', `/hmo-reviews/accreditations/${ACC}`]) {
    await page.goto(path);
    await expect(page.getByText('The official regulator does not list this HMO', { exact: false })).toBeVisible({ timeout: 60_000 });
    await clean(page);
  }
  await page.goto(`/clinics/${CLINIC}/accreditations`);
  await expect(page.getByRole('option', { name: 'Example Health (not listed by the regulator)' }).first()).toBeAttached({ timeout: 60_000 });
});

test('an acceptance waits for the plans of the chosen HMO, so "All plans" is never sent by mistake', async ({ page }) => {
  await mockHmo(page, ['CLINIC_MANAGER']);
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(ok<Management>(management)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/doctor-assignments$/, (r) => r.fulfill(ok<Assignments>(assignments)));
  await page.route(/\/api\/v1\/doctors\/d1\/accepted-hmos\/records$/, (r) => r.fulfill(ok<Data<'/doctors/{doctorId}/accepted-hmos/records'>>([])));
  let failing = true;
  await page.route(/\/api\/v1\/hmos\/[0-9a-f-]+\/plans$/, (r) => r.fulfill(failing ? json(500, { success: false, code: 'SERVER_ERROR', message: 'x', errors: {} }) : ok<Plans>([aPlan()])));
  const sent: Request[] = [];
  await page.route(/\/api\/v1\/doctors\/d1\/accepted-hmos$/, (r) => { sent.push(r.request()); return r.fulfill(json(201, { success: true, data: acceptance, message: null })); });
  await page.goto(`/clinics/${CLINIC}/accreditations`);
  const form = page.getByRole('form', { name: 'Add an accepted HMO' });
  await form.getByLabel('Accepted HMO', { exact: true }).selectOption(HMO, { timeout: 60_000 });
  await form.getByLabel('Accepted from').fill('2026-12-01');
  await expect(form.getByText('The plans of this HMO did not load', { exact: false })).toBeVisible();
  await expect(form.getByLabel('Plan')).toBeDisabled();
  await form.getByRole('button', { name: 'Submit acceptance' }).click();
  expect(sent).toHaveLength(0);
  await clean(page);
  failing = false;
  await form.getByRole('button', { name: 'Try again' }).click();
  await expect(form.getByLabel('Plan')).toBeEnabled();
  await form.getByRole('button', { name: 'Submit acceptance' }).click();
  await expect(page.getByText('Patients see it after MediConnect verifies it.')).toBeVisible();
  expect(sent).toHaveLength(1);
});

test('coverage checks say why coverage cannot be confirmed, before staff call the HMO (gate m-3)', async ({ page }) => {
  await mockHmo(page, ['CLINIC_STAFF']);
  await page.route(/\/api\/v1\/me\/clinics$/, (r) => r.fulfill(ok<Data<'/me/clinics'>>([{ id: CLINIC, name: 'Example Clinic', slug: 'example-clinic', status: 'ACTIVE', organization: { id: 'o1', name: 'Example Group', organization_type: 'CLINIC_GROUP' }, location_count: 1, cities: ['Makati'] }])));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(ok<Management>(management)));
  await page.route(/\/api\/v1\/hmos\/coverage-checks(\?.*)?$/, (r) => r.fulfill(ok<Check[]>([{ ...check, blocking_reason: { code: 'membership_not_valid_on_date', message: 'The HMO card is not valid on the date of the visit.' } }])));
  await page.goto('/coverage-checks');
  await expect(page.getByText('The HMO card is not valid on the date of the visit.', { exact: false })).toBeVisible({ timeout: 60_000 });
  await clean(page);
});
