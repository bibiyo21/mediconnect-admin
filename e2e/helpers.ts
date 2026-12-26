import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route } from '@playwright/test';
import { anAccount, type AuditRow, type Cookie, type Data, type ReviewedDoctor, type Schema } from '../tests/contract';

type Management = Data<'/clinics/{clinicId}/management'>;
type Assignments = Data<'/clinics/{clinicId}/doctor-assignments'>;
type Invitations = Data<'/clinics/{clinicId}/member-invitations'>;
type Exceptions = Data<'/schedule-exceptions'>;
type Specialties = Data<'/admin/specialties'>;
type Synonyms = Data<'/admin/search/synonyms'>;
type ZeroResults = Data<'/admin/search/zero-results/{zeroResultId}/ignore', 'post'>[]; // the list itself is documented as unknown[]
type Doctor = ReviewedDoctor;
type Detail = Data<'/appointments/{id}'>;
type Refund = Schema<'RefundResource'>;
type User = Schema<'AdminUserResource'>;
type UserAfter = Data<'/admin/users/{userId}/suspend', 'post'>;

/** WCAG 2.2 AA scan; returns readable violation ids. */
export async function axeViolations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return results.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.length})`);
}

export async function expectNoHorizontalScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
/** Every answer names its type: `ok<Data<'/path'>>(...)`. With none it accepts nothing. */
const ok = <T = never,>(data: NoInfer<T>, meta: unknown = {}) => json(200, { success: true, data, meta, message: null });
const fail = (status: number, code: string, message: string, errors: Record<string, string[]> = {}) => json(status, { success: false, message, errors, code, request_id: null });

export const admin = anAccount();

export const users: User[] = [
  { id: '01a1ec01-0000-7000-8000-00000000b001', email: 'ana.santos@example.test', mobile_masked: '+63 9•• ••• 4567', status: 'ACTIVE', roles: ['PATIENT'], first_name: 'Ana', last_name: 'Santos', mfa_enrolled: false, deletion_requested_at: null, last_login_at: '2026-11-18T01:00:00Z', created_at: '2026-11-17T01:00:00Z' },
  { id: '01a1ec01-0000-7000-8000-00000000b002', email: 'ben.cruz@example.test', mobile_masked: null, status: 'SUSPENDED', roles: ['PATIENT'], first_name: 'Ben', last_name: 'Cruz', mfa_enrolled: false, deletion_requested_at: null, last_login_at: null, created_at: '2026-11-16T01:00:00Z' },
  { id: '01a1ec01-0000-7000-8000-00000000b003', email: 'clinic.staff@example.test', mobile_masked: null, status: 'ACTIVE', roles: ['CLINIC_STAFF'], first_name: 'Cora', last_name: 'Reyes', mfa_enrolled: false, deletion_requested_at: '2026-11-18T02:00:00Z', last_login_at: '2026-11-18T02:00:00Z', created_at: '2026-11-15T01:00:00Z' },
];


export const DOCTOR_ID = '01a1ed01-0000-7000-8000-00000000d001';
const doctorBase = {
  id: DOCTOR_ID, display_name: 'Dr. Ana Reyes', professional_title: 'MD', biography: null, prc_license_number: '0123456',
  license_verification_status: 'NOT_VERIFIED', medical_school: 'Example College of Medicine', years_experience: 8, profile_completeness: 80,
  specialties: [{ id: '01a1ed01-0000-7000-8000-00000000e001', specialty_name: 'Pediatrics', subspecialty_name: null, is_primary: true, board_certified: true, verification_status: 'SELF_REPORTED' }],
  credentials: [
    { id: '01a1ed01-0000-7000-8000-00000000f001', credential_type: 'PRC_ID', original_filename: 'prc-id.pdf', mime_type: 'application/pdf', size_bytes: 182_000, scan_status: 'CLEAN', status: 'SUBMITTED', review_note: null, expires_on: '2028-05-17', downloadable: true, uploaded_at: '2026-11-19T02:00:00Z' },
    { id: '01a1ed01-0000-7000-8000-00000000f002', credential_type: 'OTHER', original_filename: 'certificate.pdf', mime_type: 'application/pdf', size_bytes: 52_000, scan_status: 'QUARANTINED', status: 'SUBMITTED', review_note: null, expires_on: null, downloadable: false, uploaded_at: '2026-11-19T02:05:00Z' },
  ],
  verification_history: [
    { from_status: null, to_status: 'REGISTERED', reason: null, occurred_at: '2026-11-18T09:00:00Z' },
    { from_status: 'REGISTERED', to_status: 'DOCUMENTS_SUBMITTED', reason: null, occurred_at: '2026-11-19T02:10:00Z' },
  ],
} satisfies Omit<ReviewedDoctor, 'onboarding_status'>;

// Refund approval (D-10b); synthetic identifiers only.
const refundRow = (n: number, extra: Partial<Refund> = {}): Refund => ({
  id: `01a1ee01-0000-7000-8000-0000000fd00${n}`, payment_id: `01a1ee01-0000-7000-8000-00000000a00${n}`, appointment_id: `01a1ee01-0000-7000-8000-00000000b00${n}`,
  amount: { amount: 50_000, currency: 'PHP' }, captured_amount: { amount: 50_000, currency: 'PHP' }, expected_amount: { amount: 50_000, currency: 'PHP' }, system_note: null, refund_percent: null, fee_waiver: null, reason_code: 'PATIENT_CANCELLATION', status: 'REQUESTED', requested_by: '01a1ee01-0000-7000-8000-00000000c001', requested_at: '2026-12-01T02:00:00Z',
  approved_by: null, approved_at: null, rejected_by: null, rejected_at: null, decision_note: null, needs_review_at: null, can_decide: true,
  returned_manually_at: null, available_actions: [], actions: [],
  review_reason: null, provider_reported: null, handled_outside_at: null, outside_books: null, returns_on_their_way: 0,
  cancellation: { cancelled_by: 'PATIENT', reason: 'SCHEDULE_CONFLICT', cancelled_at: '2026-12-01T02:00:00Z', starts_at: '2026-12-05T01:00:00Z', timezone: 'Asia/Manila', refund_eligibility: 'FULL' },
  ...extra,
});
export const refunds = [
  refundRow(1),
  refundRow(2, { amount: { amount: 25_050, currency: 'PHP' }, captured_amount: { amount: 50_100, currency: 'PHP' }, refund_percent: 50, reason_code: 'DOCTOR_CANCELLATION', can_decide: false }),
  refundRow(3, { status: 'FAILED', needs_review_at: '2026-12-02T02:00:00Z', approved_at: '2026-12-01T03:00:00Z', decision_note: 'Checked the cancellation', can_decide: false }),
];

/** Synthetic report (no real data). Amounts are integer centavos. */
export const operationalReport: Data<'/admin/reports'> = {
  period: { from: '2026-11-10', to: '2026-12-09', timezone: 'Asia/Manila' },
  scope: 'GLOBAL',
  bookings: {
    total: 12, reached_confirmed: 9,
    by_status: { PENDING_PAYMENT: 1, PENDING_CONFIRMATION: 0, CONFIRMED: 2, CHECKED_IN: 0, IN_PROGRESS: 0, COMPLETED: 6, CANCELLED: 2, EXPIRED: 1, NO_SHOW: 0, INTERRUPTED: 0 },
  },
  money: {
    captured: [{ currency: 'PHP', count: 7, amount: 1_234_500, formatted: '₱12,345.00' }],
    clinic_payments: [{ currency: 'PHP', count: 2, collected: 117_000, collected_formatted: '₱1,170.00', commission_owed: 11_700, commission_owed_formatted: '₱117.00' }],
    refunds: [
      { status: 'SUCCEEDED', currency: 'PHP', count: 1, amount: 50_000, formatted: '₱500.00' },
      { status: 'REJECTED', currency: 'PHP', count: 1, amount: 80_000, formatted: '₱800.00' },
    ],
    outside_books: [
      { currency: 'PHP', count: 1, amount: 45_000, formatted: '₱450.00' },
      { currency: '', count: 2, amount: 500, formatted: null },
      { currency: 'XX', count: 1, amount: 700, formatted: null },
    ],
  },
};

// Clinic appointment queue (D-22b); synthetic people and identifiers only.
export const APPOINTMENT_ID = '01a1ef01-0000-7000-8000-00000000a001';
export const appointment = {
  id: APPOINTMENT_ID, reference_code: 'MC-TEST01', status: 'CONFIRMED', consultation_type: 'IN_PERSON',
  starts_at: '2027-01-11T01:00:00Z', ends_at: '2027-01-11T01:20:00Z', timezone: 'Asia/Manila',
  patient: { id: 'pp1', first_name: 'Testa', last_name: 'Patient' }, doctor: { id: 'dp1', display_name: 'Dr. Ana Reyes' },
  location: { id: '01a1ec01-0000-7000-8000-00000000l001', name: 'Makati branch', clinic_id: '01a1ec01-0000-7000-8000-00000000c001', clinic_name: 'Santos Family Clinic' },
  service: { id: 'ds1', name: 'Consultation' }, payer_type: 'SELF_PAY', fee: { amount: 50_000, currency: 'PHP' }, hold_expires_at: null,
  cancelled_by_party: null, cancellation_reason: null, refund_eligibility: null, needs_rescheduling: true, checked_in_at: null,
  has_open_reschedule_proposal: false, reservation_fee_waived_by_clinic: false,
} satisfies Schema<'AppointmentResource'>;
const slot = (n: number, starts: string, mode = 'mode1'): Schema<'AvailabilitySlotResource'> => ({
  slot_id: `01a1ef01-0000-7000-8000-00000000500${n}`, starts_at: starts, ends_at: starts, local_date: starts.slice(0, 10), timezone: 'Asia/Manila',
  clinic_location_id: appointment.location.id, doctor_service_id: 'ds1', service_name: 'Consultation', consultation_type: 'IN_PERSON', doctor_service_mode_id: mode,
});
export const slots = [slot(1, '2027-01-12T02:00:00Z'), slot(2, '2027-01-12T03:00:00Z'), slot(3, '2027-01-12T05:00:00Z', 'other-mode')];

type Session = 'signedIn' | 'signedOut' | 'mfaSetup';

/**
 * Stands in for the backend so the suite runs without it (the console uses
 * cookie sessions; /auth/me tells it who is signed in).
 * `stepUpFirst`: sensitive admin calls answer STEP_UP_REQUIRED until /auth/mfa/step-up succeeds.
 */
const password = 'Correct-horse-42';

export async function mockApi(page: Page, { session = 'signedIn', stepUpFirst = false, roles = ['ADMIN'] }: { session?: Session; stepUpFirst?: boolean; roles?: string[] } = {}) {
  let state: Session = session;
  const me = { ...admin, roles };
  let steppedUp = !stepUpFirst;
  const needsStepUp = (route: Route) => {
    if (steppedUp) return false;
    void route.fulfill(fail(401, 'STEP_UP_REQUIRED', 'Confirm it is you to continue.'));
    return true;
  };

  // Every console page asks for the unread count; e2e/notifications.spec.ts puts its own inbox over this.
  await page.route(/\/api\/v1\/notifications(\?.*)?$/, (r) => r.fulfill(ok<Data<'/notifications'>>([], { next_cursor: null, unread_count: 0 })));
  await page.route('**/api/v1/notifications/unread-count', (r) => r.fulfill(ok<Data<'/notifications/unread-count'>>({ unread_count: 0 })));
  await page.route('**/api/v1/auth/change-password', (r) =>
    r.fulfill(r.request().postDataJSON().current_password === password ? ok<Data<'/auth/change-password', 'post'>>({}) : fail(422, 'VALIDATION_ERROR', 'Validation failed', { current_password: ['The password is incorrect.'] })));
  await page.route('**/sanctum/csrf-cookie', (r) => r.fulfill({ status: 204 }));
  await page.route('**/api/v1/auth/me', (r) =>
    state === 'signedIn' ? r.fulfill(ok<Data<'/auth/me'>>(me)) : state === 'mfaSetup' ? r.fulfill(fail(401, 'MFA_REQUIRED', 'Set up two-step verification.')) : r.fulfill(fail(401, 'UNAUTHENTICATED', 'Unauthenticated.')),
  );
  await page.route('**/api/v1/auth/login', (r) => {
    const body = r.request().postDataJSON() as { password: string };
    if (body.password !== 'Correct-horse-42') return r.fulfill(fail(401, 'INVALID_CREDENTIALS', 'The credentials are incorrect.'));
    return r.fulfill(ok<Cookie<Data<'/auth/login', 'post'>>>({ mfa_required: true, mfa_challenge_id: '01a1ec01-0000-7000-8000-0000000000c1', mfa_challenge_expires_at: '2026-11-19T01:05:00Z' }));
  });
  await page.route('**/api/v1/auth/mfa/verify', (r) => {
    const body = r.request().postDataJSON() as { code?: string };
    if (body.code !== '123456') return r.fulfill(fail(422, 'VALIDATION_FAILED', 'The code is incorrect or has expired.', { code: ['The code is incorrect or has expired.'] }));
    state = 'signedIn';
    return r.fulfill(ok<Cookie<Data<'/auth/mfa/verify', 'post'>>>({ user: admin, device_id: 'd1', mfa: { setup_required: false, setup_url: null } }));
  });
  await page.route('**/api/v1/auth/mfa/totp/setup', (r) => r.fulfill(r.request().postDataJSON()?.current_password === password
    ? ok<Data<'/auth/mfa/totp/setup', 'post'>>({ secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP', otpauth_uri: 'otpauth://totp/MediConnect:admin%40example.test?secret=JBSWY3DPEHPK3PXP&issuer=MediConnect' })
    : fail(422, 'VALIDATION_ERROR', 'Validation failed', { current_password: ['The password is incorrect.'] })));
  await page.route('**/api/v1/auth/mfa/recovery-codes', (r) => {
    if (needsStepUp(r)) return;
    return r.fulfill(r.request().postDataJSON().current_password === password
      ? ok<Data<'/auth/mfa/recovery-codes', 'post'>>({ recovery_codes: ['NEW1-NEW2', 'NEW3-NEW4', 'NEW5-NEW6', 'NEW7-NEW8'] })
      : fail(422, 'VALIDATION_ERROR', 'Validation failed', { current_password: ['The password is incorrect.'] }));
  });
  await page.route('**/api/v1/auth/mfa/totp/confirm', (r) => {
    state = 'signedIn';
    return r.fulfill(ok<Cookie<Data<'/auth/mfa/totp/confirm', 'post'>>>({ recovery_codes: ['A1B2-C3D4', 'E5F6-G7H8', 'J9K1-L2M3', 'N4P5-Q6R7'] }));
  });
  await page.route('**/api/v1/auth/mfa/step-up', (r) => {
    steppedUp = true;
    return r.fulfill(ok<Data<'/auth/mfa/step-up', 'post'>>({ step_up_expires_at: '2026-11-19T01:10:00Z' }));
  });
  await page.route('**/api/v1/auth/logout', (r) => {
    state = 'signedOut';
    return r.fulfill(ok<Data<'/auth/logout', 'post'>>({}));
  });
  await page.route(/\/api\/v1\/admin\/reports(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/reports'>>(operationalReport)));
  await page.route('**/api/v1/admin/overview', (r) => r.fulfill(ok<Data<'/admin/overview'>>({ users: { total: 3, active: 2, suspended: 1, pending_deletion: 1 }, patients: 2, dependents: 1, security_events_24h: 4 })));
  await page.route(/\/api\/v1\/admin\/users(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/users'>>(users, { page: 1, per_page: 25, total: users.length, last_page: 1 })));
  await page.route(/\/api\/v1\/admin\/users\/[^/]+$/, (r) => {
    const id = r.request().url().split('/').pop();
    const user = users.find((u) => u.id === id);
    return user ? r.fulfill(ok<Data<'/admin/users/{userId}'>>(user)) : r.fulfill(fail(404, 'NOT_FOUND', 'Not found.'));
  });
  await page.route(/\/api\/v1\/admin\/users\/[^/]+\/(suspend|reactivate)$/, (r) => {
    if (needsStepUp(r)) return;
    const [, id, action] = r.request().url().match(/users\/([^/]+)\/(suspend|reactivate)$/) ?? [];
    const user = users.find((u) => u.id === id)!;
    return r.fulfill(ok<UserAfter>({ ...user, status: action === 'suspend' ? 'SUSPENDED' : 'ACTIVE' }));
  });
  await page.route(/\/api\/v1\/admin\/users\/[^/]+\/roles$/, (r) => {
    if (needsStepUp(r)) return;
    const id = r.request().url().split('/').slice(-2)[0];
    const body = r.request().postDataJSON() as { roles: string[] };
    return r.fulfill(ok<Data<'/admin/users/{userId}/roles', 'put'>>({ ...users.find((u) => u.id === id)!, roles: body.roles }));
  });
  await page.route(/\/api\/v1\/admin\/audit-logs(\?.*)?$/, (r) =>
    r.fulfill(ok<AuditRow[]>([
      { id: 2, occurred_at: '2026-11-18T03:00:00Z', actor_user_id: admin.id, actor_roles: 'ADMIN', action: 'user.suspended', subject_type: 'user', subject_id: users[1].id, changes: { reason: 'Reported abuse, ticket 123' }, is_access_event: false, request_id: 'req-2' },
      { id: 1, occurred_at: '2026-11-18T02:00:00Z', actor_user_id: null, actor_roles: null, action: 'rbac.role_assigned', subject_type: 'user', subject_id: users[2].id, changes: { role: 'CLINIC_STAFF' }, is_access_event: false, request_id: null },
    ], { page: 1, per_page: 50, total: 2, last_page: 1 })),
  );
  const specialties: Specialties = [
    { id: '01a1ec01-0000-7000-8000-00000000s001', name: 'Cardiology', slug: 'cardiology', synonyms: ['cardiologist', 'heart doctor'], is_active: true, review_status: 'PENDING_REVIEW', subspecialties: [{ id: '01a1ec01-0000-7000-8000-00000000u001', name: 'Interventional Cardiology', slug: 'interventional-cardiology', is_active: true }] },
    { id: '01a1ec01-0000-7000-8000-00000000s002', name: 'Pediatrics', slug: 'pediatrics', synonyms: ['pediatrician', 'pedia'], is_active: true, review_status: 'REVIEWED', subspecialties: [] },
    { id: '01a1ec01-0000-7000-8000-00000000s003', name: 'Radiology', slug: 'radiology', synonyms: [], is_active: false, review_status: 'REVIEWED', subspecialties: [] },
  ];
  await page.route(/\/api\/v1\/admin\/specialties$/, (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON() as { name: string; synonyms: string[] };
      return r.fulfill(json(201, { success: true, data: { id: 'new', name: body.name, slug: body.name.toLowerCase(), synonyms: body.synonyms, is_active: true, review_status: 'REVIEWED', subspecialties: [] } satisfies Data<'/admin/specialties', 'post'>, meta: {}, message: null }));
    }
    return r.fulfill(ok<Specialties>(specialties));
  });
  await page.route(/\/api\/v1\/admin\/specialties\/[^/]+$/, (r) => {
    const id = r.request().url().split('/').pop();
    const s = specialties.find((x) => x.id === id)!;
    return r.fulfill(ok<Data<'/admin/specialties/{specialtyId}', 'patch'>>({ ...s, ...(r.request().postDataJSON() as Partial<typeof s>) }));
  });
  const canManage = roles.some((r) => ['ADMIN', 'SUPER_ADMIN', 'CLINIC_MANAGER'].includes(r));
  let clinic: Management = {
    id: '01a1ec01-0000-7000-8000-00000000c001', name: 'Santos Family Clinic', slug: 'santos-family-clinic', description: 'Family care in Makati.', status: 'ACTIVE',
    organization: { id: 'o1', name: 'Santos Medical Group', legal_name: null, organization_type: 'CLINIC_GROUP' },
    locations: [{
      id: '01a1ec01-0000-7000-8000-00000000l001', name: 'Makati branch', address_line1: '12 Mabini St', address_line2: null, barangay: 'Poblacion', city: 'Makati', province: null, postal_code: '1210',
      latitude: null, longitude: null, timezone: 'Asia/Manila', phone: '+63281234567', hospital_name: null, status: 'ACTIVE',
      operating_hours: [{ day_of_week: 1, opens_at: '08:00', closes_at: '12:00' }, { day_of_week: 1, opens_at: '13:00', closes_at: '17:00' }],
      services: [{ id: 'sv1', name: 'Laboratory', description: null, default_duration_minutes: 15, status: 'ACTIVE' }],
    }],
    holidays: [{ id: 'h1', clinic_location_id: null, date: '2026-12-25', name: 'Christmas Day', is_closed: true, special_opens_at: null, special_closes_at: null }],
    members: [{ id: 'm1', user_id: 'u1', name: 'Cora Reyes', email: 'clinic.staff@example.test', mobile_masked: null, member_role: 'CLINIC_STAFF', clinic_location_id: null, joined_at: '2026-11-18T02:00:00Z' }],
    abilities: { update: canManage, manage_hours: canManage, manage_staff: canManage, manage_doctors: canManage },
  };
  let assignments: Assignments = [{
    id: 'as1', status: 'ACTIVE', doctor_profile_id: 'dp1', doctor_display_name: 'Dr. Ana Reyes', clinic_id: clinic.id, clinic_name: clinic.name,
    clinic_location_id: clinic.locations[0].id, location_name: 'Makati branch', location_city: 'Makati', effective_from: '2026-11-19T02:00:00Z', effective_until: null, end_reason: null, requested_at: '2026-11-18T02:00:00Z',
  }];
  await page.route(/\/api\/v1\/clinics\/[^/]+\/doctor-assignments$/, (r) => r.fulfill(ok<Assignments>(assignments)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/doctors$/, (r) => {
    const { prc_license_number } = r.request().postDataJSON() as { prc_license_number: string };
    if (prc_license_number === '9999999') return r.fulfill(json(422, { success: false, message: 'Validation failed.', errors: { prc_license_number: ['No verified doctor on MediConnect has this licence number.'] }, code: 'VALIDATION_FAILED' }));
    const created: Assignments[number] = { ...assignments[0], id: 'as2', status: 'PENDING', doctor_display_name: 'Dr. Ben Cruz', effective_from: null, requested_at: '2026-11-20T02:00:00Z' };
    assignments = [...assignments, created];
    return r.fulfill(json(201, { success: true, data: created satisfies Assignments[number], meta: {}, message: null }));
  });
  // Doctor schedules and time off at the clinic (4.9); test fixtures only.
  const locationId = clinic.locations[0].id;
  await page.route(/\/api\/v1\/clinics\/[^/]+\/service-modes$/, (r) => r.fulfill(ok<Data<'/clinics/{clinicId}/service-modes'>>([{ doctor_service_id: 'ds1', doctor_profile_id: 'dp1', service_name: 'Consultation', consultation_type: 'IN_PERSON', clinic_location_id: locationId, location_name: 'Makati branch', service_mode: 'APPOINTMENT', service_mode_id: 'mode1', effective_from: '2026-11-20' }])));
  await page.route(/\/api\/v1\/schedules\?clinic_id=.*$/, (r) => r.fulfill(ok<Data<'/schedules'>>([{
    id: 'sch1', doctor_profile_id: 'dp1', name: 'Makati mornings', status: 'ACTIVE', version: 2, effective_from: '2026-11-23', effective_until: null,
    shifts: [{ id: 'sh1', day_of_week: 1, doctor_service_mode_id: 'mode1', clinic_location_id: locationId, starts_at: '09:00', ends_at: '12:00', timezone: 'Asia/Manila', slot_duration_minutes: 20, buffer_minutes: 5, max_appointments: 8, walkin_capacity: null, breaks: [{ starts_at: '10:30', ends_at: '10:45', label: null }] }],
  }])));
  let clinicExceptions: Exceptions = [
    { id: 'ex1', doctor_profile_id: 'dp1', clinic_location_id: null, doctor_service_mode_id: null, exception_type: 'VACATION', effect: 'BLOCK', priority: 2, starts_at: '2026-12-23T16:00:00Z', ends_at: '2026-12-27T15:59:00Z', reason: null, status: 'ACTIVE' },
  ];
  await page.route(/\/api\/v1\/schedule-exceptions(\?.*)?$/, (r) => {
    if (r.request().method() !== 'POST') return r.fulfill(ok<Exceptions>(clinicExceptions));
    const body = r.request().postDataJSON() as Record<string, unknown>;
    const created = { id: 'ex2', doctor_service_mode_id: null, effect: 'BLOCK', priority: 3, status: 'ACTIVE', ...body, starts_at: '2026-12-01T01:00:00Z', ends_at: '2026-12-01T04:00:00Z' };
    clinicExceptions = [...clinicExceptions, created as Exceptions[number]];
    return r.fulfill(json(201, { success: true, data: { ...created, affected_appointments: ['ap1'] } satisfies Data<'/schedule-exceptions', 'post'>, meta: {}, message: null }));
  });
  const summary: Data<'/me/clinics'>[number] = { id: clinic.id, name: clinic.name, slug: clinic.slug, status: 'ACTIVE', organization: { id: 'o1', name: 'Santos Medical Group', organization_type: 'CLINIC_GROUP' }, location_count: 1, cities: ['Makati'] };
  await page.route(/\/api\/v1\/admin\/clinics(\?.*)?$/, (r) => r.request().method() === 'POST'
    ? r.fulfill(json(201, { success: true, data: { ...clinic, id: 'new-clinic' } satisfies Data<'/admin/clinics', 'post'>, meta: {}, message: null }))
    : r.fulfill(ok<Data<'/admin/clinics'>>([summary], { page: 1, per_page: 100, total: 1, last_page: 1 })));
  await page.route('**/api/v1/me/clinics', (r) => r.fulfill(ok<Data<'/me/clinics'>>([summary])));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/management$/, (r) => r.fulfill(ok<Management>(clinic)));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/locations\/[^/]+\/operating-hours$/, (r) => {
    const body = r.request().postDataJSON() as { hours: typeof clinic.locations[0]['operating_hours'] };
    clinic = { ...clinic, locations: [{ ...clinic.locations[0], operating_hours: body.hours }] };
    return r.fulfill(ok<Data<'/clinics/{clinicId}/locations/{locationId}/operating-hours', 'put'>>(clinic));
  });
  // Member invitations (HAG-125): adding only invites, so the member list does not change. The answers never depend on whether an account exists.
  let invitations: Invitations = [{ id: 'inv1', contact: 'eva.cruz@example.test', member_role: 'CLINIC_STAFF', clinic_location_id: null, status: 'WAITING', invited_at: '2026-11-18T02:00:00Z', expires_at: '2026-12-02T02:00:00Z' }];
  await page.route(/\/api\/v1\/clinics\/[^/]+\/members$/, (r) => {
    const body = r.request().postDataJSON() as { email: string; member_role: string };
    const refuse = (message: string) => r.fulfill(fail(422, 'VALIDATION_FAILED', 'Validation failed', { email: [message] }));
    if (clinic.members.some((m) => m.email === body.email)) return refuse('This person is already a member here.');
    if (invitations.some((i) => i.contact === body.email)) return refuse('You have already invited this address here.');
    invitations = [{ id: `inv${invitations.length + 1}`, contact: body.email, member_role: body.member_role, clinic_location_id: null, status: 'WAITING', invited_at: '2026-11-19T02:00:00Z', expires_at: '2026-12-03T02:00:00Z' }, ...invitations];
    return r.fulfill(json(201, { success: true, data: clinic satisfies Data<'/clinics/{clinicId}/members', 'post'>, meta: {}, message: null }));
  });
  await page.route(/\/api\/v1\/clinics\/[^/]+\/member-invitations(\?.*)?$/, (r) => r.fulfill(ok<Invitations>(invitations, { page: 1, per_page: 25, total: invitations.length, last_page: 1 })));
  await page.route(/\/api\/v1\/clinics\/[^/]+\/member-invitations\/[^/?]+$/, (r) => {
    const id = r.request().url().split('/').pop();
    const found = invitations.find((i) => i.id === id);
    if (!found) return r.fulfill(fail(409, 'INVALID_STATE_TRANSITION', 'This invitation is no longer open.'));
    invitations = invitations.filter((i) => i.id !== id);
    return r.fulfill(ok<Data<'/clinics/{clinicId}/member-invitations/{invitationId}', 'delete'>>({ ...found, contact: null, status: 'WITHDRAWN' }));
  });
  await page.route(/\/api\/v1\/admin\/settings$/, (r) => r.fulfill(ok<Data<'/admin/settings'>>([{ key: 'booking.max_days_ahead', value: 60, updated_by: admin.id, updated_at: '2026-11-18T03:00:00Z' }])));
  await page.route(/\/api\/v1\/admin\/settings\/[^/]+$/, (r) => {
    if (needsStepUp(r)) return;
    const key = r.request().url().split('/').pop();
    return r.fulfill(ok<Data<'/admin/settings/{settingKey}', 'put'>>({ key: key!, value: (r.request().postDataJSON() as { value: string }).value }));
  });

  let doctor: Doctor = { ...doctorBase, onboarding_status: 'DOCUMENTS_SUBMITTED' };
  await page.route(/\/api\/v1\/admin\/doctors(\?.*)?$/, (r) => r.fulfill(ok<Data<'/admin/doctors'>>([{ id: DOCTOR_ID, display_name: doctor.display_name, professional_title: 'MD', onboarding_status: doctor.onboarding_status, submitted_at: '2026-11-19T02:10:00Z', document_count: 2, profile_completeness: 80 }], { page: 1, per_page: 25, total: 1, last_page: 1 })));
  await page.route(/\/api\/v1\/admin\/doctors\/[^/]+$/, (r) => r.fulfill(ok<Doctor>(doctor)));
  await page.route(/\/api\/v1\/admin\/doctors\/[^/]+\/start-review$/, (r) => {
    doctor = { ...doctor, onboarding_status: 'UNDER_REVIEW', verification_history: [...doctor.verification_history, { from_status: 'DOCUMENTS_SUBMITTED', to_status: 'UNDER_REVIEW', reason: null, occurred_at: '2026-11-19T03:00:00Z' }] };
    return r.fulfill(ok<Doctor>(doctor));
  });
  await page.route(/\/api\/v1\/admin\/doctors\/[^/]+\/credentials\/[^/]+\/download-url$/, (r) =>
    r.fulfill(ok<Data<'/admin/doctors/{doctorId}/credentials/{credentialId}/download-url'>>({ url: 'http://localhost:8000/api/v1/doctors/credentials/test/file?signature=test', expires_at: '2026-11-19T03:05:00Z' })));
  await page.route(/\/api\/v1\/admin\/doctors\/[^/]+\/credentials\/[^/]+\/review$/, (r) => {
    const credentialId = r.request().url().split('/').at(-2);
    const { decision, note } = r.request().postDataJSON() as { decision: Schema<'AdminDoctorResource'>['credentials'][number]['status']; note: string | null };
    doctor = { ...doctor, credentials: doctor.credentials.map((c) => (c.id === credentialId ? { ...c, status: decision, review_note: note } : c)) };
    return r.fulfill(ok<Data<'/admin/doctors/{doctorId}/credentials/{credentialId}/review', 'post'>>(doctor.credentials.find((c) => c.id === credentialId)!));
  });
  await page.route(/\/api\/v1\/admin\/doctors\/[^/]+\/verify$/, (r) => {
    if (needsStepUp(r)) return;
    doctor = { ...doctor, onboarding_status: 'VERIFIED', license_verification_status: 'VERIFIED', verification_history: [...doctor.verification_history, { from_status: 'UNDER_REVIEW', to_status: 'VERIFIED', reason: null, occurred_at: '2026-11-19T03:10:00Z' }] };
    return r.fulfill(ok<Doctor>(doctor));
  });

  let refundRows: Refund[] = refunds.map((x) => ({ ...x }));
  await page.route(/\/api\/v1\/admin\/refunds(\?.*)?$/, (r) => {
    const status = new URL(r.request().url()).searchParams.get('status') ?? 'REQUESTED';
    const rows = refundRows.filter((x) => x.status === status);
    return r.fulfill(ok<Data<'/admin/refunds'>>(rows, { page: 1, per_page: 25, total: rows.length, last_page: 1 }));
  });
  await page.route(/\/api\/v1\/admin\/refunds\/[^/]+\/(approve|reject)$/, (r) => {
    if (needsStepUp(r)) return;
    const [, id, action] = r.request().url().match(/refunds\/([^/]+)\/(approve|reject)$/) ?? [];
    const { reason } = r.request().postDataJSON() as { reason: string };
    const updated: Refund = { ...refundRows.find((x) => x.id === id)!, status: action === 'approve' ? 'APPROVED' : 'REJECTED', decision_note: reason, can_decide: false };
    const held = refundRows.find((x) => x.id === id)!;
    // Set-aside money is never dismissed: a rejection is only noted and the refund stays in the queue.
    if (action === 'reject' && held.system_note) Object.assign(updated, { status: 'REQUESTED', needs_review_at: '2026-12-23T03:00:00Z', can_decide: true });
    refundRows = refundRows.map((x) => (x.id === id ? updated : x));
    return r.fulfill(ok<Data<'/admin/refunds/{refundId}/approve', 'post'>>(updated));
  });

  // Appointment queue: the detail changes as proposals are sent and withdrawn, and as the front desk acts.
  let proposal: Detail['reschedule_proposal'] = null;
  let status: Detail['status'] = appointment.status;
  const detail = (): Detail => ({
    ...appointment, status, history: [], doctor_service_mode_id: 'mode1', reschedule_proposal: proposal, coverage: null, clinic_payment: null,
    // cancel is offered by the API but is not part of this screen.
    allowed_actions: ['cancel', ...(status === 'CONFIRMED' ? (['check_in', 'no_show'] as const) : status === 'CHECKED_IN' ? (['no_show'] as const) : []),
      ...(status === 'NO_SHOW' ? [] : [proposal ? ('withdraw_reschedule' as const) : ('propose_reschedule' as const)])],
  });
  await page.route(/\/api\/v1\/appointments\/[^/]+\/(check-in|no-show)$/, (r) => {
    status = r.request().url().endsWith('/check-in') ? 'CHECKED_IN' : 'NO_SHOW';
    // The API closes an open reschedule proposal when the desk checks in or marks a no-show.
    proposal = null;
    return r.fulfill(ok<Detail>(detail()));
  });
  await page.route(/\/api\/v1\/appointments(\?.*)?$/, (r) => {
    // As the API filters: the console asks for bookings waiting for approval on every page.
    const wanted = new URL(r.request().url()).searchParams.get('status');
    return r.fulfill(ok<Data<'/appointments'>>(wanted && wanted !== appointment.status ? [] : [appointment], { next_cursor: null }));
  });
  await page.route(/\/api\/v1\/appointments\/[^/]+$/, (r) => r.fulfill(ok<Detail>(detail())));
  // Nothing waits for an answer unless a spec says so (e2e/approvals.spec.ts).
  await page.route(/\/api\/v1\/appointments\/awaiting-answer(\?.*)?$/, (r) => r.fulfill(ok<Data<'/appointments/awaiting-answer'>>({ count: 0, nearest_confirm_by: null, appointments: [] })));
  await page.route(/\/api\/v1\/doctors\/[^/]+\/availability(\?.*)?$/, (r) => r.fulfill(ok<Data<'/doctors/{doctorId}/availability'>>(slots)));
  await page.route(/\/api\/v1\/appointments\/[^/]+\/reschedule-proposals$/, (r) => {
    const { slot_id } = r.request().postDataJSON() as { slot_id: string };
    const chosen = slots.find((s) => s.slot_id === slot_id)!;
    proposal = { id: '01a1ef01-0000-7000-8000-00000000f001', proposed_by: 'CLINIC', starts_at: chosen.starts_at, ends_at: chosen.ends_at, expires_at: '2027-01-10T01:00:00Z', free_cancel_until_if_accepted: null };
    return r.fulfill(json(201, { success: true, data: detail(), meta: {}, message: null }));
  });
  await page.route(/\/api\/v1\/appointments\/[^/]+\/reschedule-proposals\/[^/]+\/withdraw$/, (r) => { proposal = null; return r.fulfill(ok<Detail>(detail())); });

  // Search curation (3.4); test fixtures only.
  let zeroResults: ZeroResults = [{ id: 'zr1', query: 'kardyolohista', collection: 'doctors', occurrences: 7, first_seen_at: '2026-11-18T02:00:00Z', last_seen_at: '2026-11-20T01:00:00Z', status: 'NEW' }];
  let synonymGroups: Synonyms = [{ id: 'sy1', synonyms: ['pediatrics', 'pediatrician', 'pedia'], root_term: null, status: 'ACTIVE', updated_at: '2026-11-20T00:00:00Z' }];
  await page.route('**/api/v1/admin/search/overview', (r) => r.fulfill(ok<Data<'/admin/search/overview'>>({ days: 7, searches: 1240, zero_result_rate: 0.031, cache_hit_rate: 0.62, degraded_rate: 0, latency_ms: { p50: 18, p95: 64, p99: 120 }, top_queries: [{ query: 'pediatrics', searches: 210 }], open_zero_results: zeroResults.length })));
  await page.route(/\/api\/v1\/admin\/search\/zero-results(\?.*)?$/, (r) => r.fulfill(ok<ZeroResults>(zeroResults, { page: 1, per_page: 25, total: zeroResults.length, last_page: 1 })));
  await page.route(/\/api\/v1\/admin\/search\/zero-results\/[^/]+\/ignore$/, (r) => { const ignored = zeroResults[0]; zeroResults = []; return r.fulfill(ok<Data<'/admin/search/zero-results/{zeroResultId}/ignore', 'post'>>({ ...ignored, status: 'IGNORED' })); });
  await page.route(/\/api\/v1\/admin\/search\/synonyms(\?.*)?$/, (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON() as { synonyms: string[]; zero_result_id?: string };
      const created = { id: `sy${synonymGroups.length + 1}`, synonyms: body.synonyms.map((t) => t.toLowerCase()), root_term: null, status: 'ACTIVE', updated_at: '2026-11-20T02:00:00Z' };
      synonymGroups = [...synonymGroups, created];
      if (body.zero_result_id) zeroResults = zeroResults.filter((z) => z.id !== body.zero_result_id);
      return r.fulfill(json(201, { success: true, data: { ...created, synced: true } satisfies Data<'/admin/search/synonyms', 'post'>, meta: {}, message: null }));
    }
    return r.fulfill(ok<Synonyms>(synonymGroups));
  });
  await page.route(/\/api\/v1\/admin\/search\/synonyms\/[^/]+$/, (r) => {
    const removed = synonymGroups.find((s) => r.request().url().endsWith(s.id))!;
    synonymGroups = synonymGroups.filter((s) => s !== removed);
    return r.fulfill(ok<Data<'/admin/search/synonyms/{synonymId}', 'patch'>>({ ...removed, status: 'INACTIVE', synced: true }));
  });
}
