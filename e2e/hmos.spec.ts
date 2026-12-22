import { expect, test, type Page, type Request } from '@playwright/test';
import { axeViolations, expectNoHorizontalScroll, mockApi } from './helpers';

const HMO = '01a1ee02-0000-7000-8000-000000000001';
const OTHER = '01a1ee02-0000-7000-8000-000000000002';
const ACC = '01a1ee02-0000-7000-8000-0000000000a1';
const CLINIC = '01a1ee02-0000-7000-8000-0000000000c1';
const LOCATION = '01a1ec01-0000-7000-8000-00000000l001';

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
const ok = (data: unknown, meta: unknown = { page: 1, per_page: 25, total: 1, last_page: 1 }) => json(200, { success: true, data, meta, message: null });

// Synthetic data only.
const hmo = {
  id: HMO, canonical_name: 'Example Health', legal_name: 'Example Health Inc.', slug: 'example-health', organization_type: 'HMO', ic_license_number: null, regulatory_status: 'UNKNOWN',
  verification_status: 'VERIFIED', source_reference: 'Synthetic list', source_date: null, verified_at: null, is_active: true, status: 'ACTIVE', merged_into_hmo_id: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
};
const accreditation = {
  id: ACC, clinic_id: CLINIC, hmo: { id: HMO, name: 'Example Health' }, clinic_location_id: LOCATION, accreditation_reference: 'REF-1', effective_from: '2026-12-01', effective_until: null,
  verification_status: 'PENDING', documents: [{ id: 'doc1', document_type: 'ACCREDITATION_LETTER', scan_status: 'CLEAN', approved: false }], history: [{ from: null, to: 'PENDING', actor_id: null, reason: null, occurred_at: '2026-12-01T02:00:00Z' }],
};
const check = {
  id: '01a1ee02-0000-7000-8000-0000000000d1', status: 'PENDING', appointment: { id: 'a1', reference_code: 'MC-TEST-1', starts_at: '2027-01-12T02:00:00Z' }, walk_in: null,
  patient: { first_name: 'Test', last_name: 'Patient' }, hmo_name: 'Example Health', plan_name: null, membership_number_masked: '••••1234', loa_required: false, checked_at: null, self_pay_consented: false, created_at: '2026-12-20T02:00:00Z',
};

async function mockHmo(page: Page, roles = ['ADMIN']) {
  await mockApi(page, { roles });
  await page.route(/\/api\/v1\/admin\/hmos(\?.*)?$/, (r) => r.fulfill(ok([hmo])));
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+$/, (r) => r.fulfill(ok(hmo)));
  await page.route(/\/api\/v1\/admin\/hmos\/[0-9a-f-]+\/plans$/, (r) => r.fulfill(ok([])));
  await page.route(/\/api\/v1\/admin\/hmos\/submissions(\?.*)?$/, (r) => r.fulfill(ok([{
    id: 's1', submitted_name: 'Exmple Helth', normalized_name: 'exmple helth', status: 'PENDING_REVIEW', submitter_count: 2, resolved_hmo: null,
    candidates: [{ hmo_id: HMO, name: 'Example Health', level: 'FUZZY', score: 0.8, band: 'LIKELY', reason: 'name_similarity' }], reviewed_by: null, reviewed_at: null, created_at: '2026-12-01T00:00:00Z',
  }])));
  await page.route(/\/api\/v1\/admin\/hmos\/duplicates(\?.*)?$/, (r) => r.fulfill(ok([{
    id: 'dup1', source: { id: HMO, name: 'Example Health', verification_status: 'VERIFIED' }, candidate: { id: OTHER, name: 'Example Healthcare', verification_status: 'UNVERIFIED' },
    similarity_score: 0.82, match_reason: 'name_similarity', relationship_type: 'UNKNOWN', review_status: 'OPEN', reviewed_at: null, created_at: '2026-12-01T00:00:00Z',
  }])));
  await page.route(/\/api\/v1\/hmos(\?.*)?$/, (r) => r.fulfill(ok([{ id: HMO, name: 'Example Health', organization_type: 'HMO', redirected_from: null }])));
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations(\?.*)?$/, (r) => r.fulfill(ok([accreditation])));
  await page.route(/\/api\/v1\/admin\/hmo-reviews\/accreditations\/[0-9a-f-]+$/, (r) => r.fulfill(ok(accreditation)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/locations\/[^/]+\/hmo-accreditations$/, (r) => r.fulfill(ok([accreditation])));
  await page.route(/\/api\/v1\/hmos\/coverage-checks(\?.*)?$/, (r) => r.fulfill(ok([check])));
}

async function clean(page: Page) {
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

  await expect(page.getByText('This visit was moved')).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].method()).toBe('PATCH');
  expect(sent[0].postDataJSON()).toEqual({ status: 'REJECTED', expected_starts_at: check.appointment.starts_at, loa_reference: null, notes: null });
  expect(sent[0].headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});
