import type { Page, Request, Route } from '@playwright/test';
import { admin, mockApi } from './helpers';
import { type Data, type Schema } from '../tests/contract';

/** Mocked manual-payout API for the console specs. Synthetic identifiers only; no real account data. */
export const DOCTOR = '01a1ed01-0000-7000-8000-00000000d0aa';
export const OTHER_USER = '01a1ee01-0000-7000-8000-00000000c001';
export const THIRD_USER = '01a1ee01-0000-7000-8000-00000000c002';
export const ME = admin.id;
/** The only full account number in these specs. It must never appear on a screen, in storage, in the URL or in the console. */
export const FULL_NUMBER = '0012345678901234';

const json = (status: number, body: unknown) => ({ status, contentType: 'application/json', body: JSON.stringify(body) });
export type Payout = Schema<'PayoutResource'>;
export type PayoutAccount = Schema<'PayoutAccountResource'>;
export type Summary = Data<'/admin/doctors/{doctorProfileId}/payout-account'>;
/** Every answer names its type: `ok<Data<'/path'>>(...)`. With none it accepts nothing. */
export const ok = <T = never,>(data: NoInfer<T>, meta: object = {}) => json(200, { success: true, data, meta, message: null });
export const created = <T = never,>(data: NoInfer<T>) => json(201, { success: true, data, meta: {}, message: null });
export const fail = (status: number, code: string, message: string, extra: { reason_code?: string; errors?: Record<string, string[]> } = {}) =>
  json(status, { success: false, message, errors: extra.errors ?? {}, code, reason_code: extra.reason_code, request_id: null });
export const refuse = (reason: string, message: string, status = 409) => fail(status, 'INVALID_STATE_TRANSITION', message, { reason_code: reason });

const accountSummary: NonNullable<Payout['account']> = { method: 'BANK', bank_code: 'BDO', account_name: 'Ana Reyes', last4: '4321', masked_number: '•••• 4321', status: 'ACTIVE', verification_status: 'VERIFIED' };

export const payout = (n: number, extra: Partial<Payout> = {}): Payout => ({
  id: `01a1ef01-0000-7000-8000-0000000b000${n}`, doctor_profile_id: DOCTOR, doctor_name: 'Dr. Ana Reyes', amount: { amount: 150_000, currency: 'PHP' }, status: 'DRAFT',
  account: accountSummary, created_by: OTHER_USER, created_at: '2026-12-08T02:00:00Z', approved_by: null, approved_at: null, approval_note: null,
  paid_at: null, bank_reference: null, cancelled_at: null, cancel_reason: null, can_approve: true, ...extra,
});

export const account = (extra: Partial<PayoutAccount> = {}): PayoutAccount => ({
  id: '01a1ef01-0000-7000-8000-0000000ac001', doctor_profile_id: DOCTOR, method: 'BANK', bank_code: 'BDO', account_name: 'Ana Reyes', last4: '4321', masked_number: '•••• 4321',
  status: 'ACTIVE', verification_status: 'PENDING', set_by: OTHER_USER, created_at: '2026-12-08T01:00:00Z', verified_by: null, verified_at: null, ...extra,
});

export const P = { draft: payout(1), mine: payout(2, { created_by: ME, can_approve: false }), approved: payout(3, { status: 'APPROVED', approved_by: THIRD_USER, approved_at: '2026-12-08T03:00:00Z', approval_note: 'Checked the amount', can_approve: false }), paid: payout(4, { status: 'PAID', approved_by: THIRD_USER, approved_at: '2026-12-08T03:00:00Z', paid_at: '2026-12-08T05:00:00Z', bank_reference: 'BDO-778899', can_approve: false }) };

export const url = {
  approve: /\/admin\/payouts\/[^/]+\/approve$/,
  markPaid: /\/admin\/payouts\/[^/]+\/mark-paid$/,
  cancel: /\/admin\/payouts\/[^/]+\/cancel$/,
  create: /\/admin\/payouts$/,
  account: /\/admin\/doctors\/[^/]+\/payout-account$/,
  verify: /\/admin\/doctors\/[^/]+\/payout-account\/verify$/,
};

export interface State { payouts: Payout[]; account: PayoutAccount | null; withdrawable: number }

/** Mocks the console session and the payout endpoints. Later `page.route` calls in a test win and may `route.fallback()` to these. */
export async function mockPayouts(page: Page, { roles = ['FINANCE_OFFICER'], stepUpFirst = false, accountState = account(), withdrawable = 400_000, payouts = [P.draft, P.mine, P.approved, P.paid] }:
  { roles?: string[]; stepUpFirst?: boolean; accountState?: PayoutAccount | null; withdrawable?: number; payouts?: Payout[] } = {}) {
  await mockApi(page, { roles });
  const state: State = { payouts: payouts.map((p) => ({ ...p })), account: accountState ? { ...accountState } : null, withdrawable };
  let steppedUp = !stepUpFirst;
  /** Mirrors the API: only FINANCE_OFFICER may write payouts or payout accounts (owner, 2026-12-09). */
  const canWrite = roles.includes('FINANCE_OFFICER');
  const gate = (route: Route) => {
    if (!canWrite) {
      void route.fulfill(fail(403, 'FORBIDDEN', 'You do not have permission to change payouts.'));
      return true;
    }
    if (steppedUp) return false;
    void route.fulfill(fail(401, 'STEP_UP_REQUIRED', 'Confirm it is you to continue.'));
    return true;
  };
  await page.route('**/api/v1/auth/mfa/step-up', (r) => { steppedUp = true; return r.fulfill(ok<Data<'/auth/mfa/step-up', 'post'>>({ step_up_expires_at: '2026-12-09T01:10:00Z' })); });

  const update = (id: string, patch: Partial<Payout>) => {
    state.payouts = state.payouts.map((p) => (p.id === id ? { ...p, ...patch } : p));
    return state.payouts.find((p) => p.id === id)!;
  };
  /** Mirrors the API: expected_status is the status the caller saw; a different current status is refused and nothing changes. Cancel requires it. */
  const staleStatus = (r: Route, row: Payout, required = false) => {
    const { expected_status } = r.request().postDataJSON() as { expected_status?: string };
    if (expected_status === undefined && required) return fail(422, 'VALIDATION_FAILED', 'Validation failed.', { errors: { expected_status: ['The expected status field is required.'] } });
    if (expected_status !== undefined && expected_status !== row.status) return fail(409, 'INVALID_STATE_TRANSITION', 'The payout has changed since you opened it.', { reason_code: 'payout_status_changed', errors: { current_status: [row.status] } });
    return null;
  };
  const idOf = (r: Route) => r.request().url().match(/payouts\/([^/?]+)/)?.[1] ?? '';

  await page.route(/\/api\/v1\/admin\/payouts(\?.*)?$/, (r) => {
    if (r.request().method() === 'POST') {
      if (gate(r)) return;
      const { amount } = r.request().postDataJSON() as { amount: number };
      if (amount < 50_000) return r.fulfill(fail(422, 'VALIDATION_FAILED', 'Validation failed.', { reason_code: 'below_minimum', errors: { amount: ['The amount is below the minimum payout of 50000 minor units.'] } }));
      if (amount > state.withdrawable) return r.fulfill(fail(422, 'VALIDATION_FAILED', 'Validation failed.', { reason_code: 'exceeds_withdrawable', errors: { amount: ['The amount is more than the doctor can be paid now.'] } }));
      const row = payout(9, { amount: { amount, currency: 'PHP' }, created_by: ME, can_approve: false });
      state.payouts = [row, ...state.payouts];
      state.withdrawable -= amount;
      return r.fulfill(created<Data<'/admin/payouts', 'post'>>(row));
    }
    const params = new URL(r.request().url()).searchParams;
    const status = params.get('status');
    const rows = state.payouts.filter((p) => !status || p.status === status);
    return r.fulfill(ok<Data<'/admin/payouts'>>(rows, { page: 1, per_page: 25, total: rows.length, last_page: 1 }));
  });
  await page.route(/\/api\/v1\/admin\/payouts\/[^/?]+$/, (r) => {
    const row = state.payouts.find((p) => p.id === idOf(r));
    return row ? r.fulfill(ok<Data<'/admin/payouts/{id}'>>(row)) : r.fulfill(fail(404, 'NOT_FOUND', 'Payout not found.'));
  });
  await page.route(/\/api\/v1\/admin\/payouts\/[^/]+\/approve$/, (r) => {
    if (gate(r)) return;
    const row = state.payouts.find((p) => p.id === idOf(r))!;
    if (row.created_by === ME) return r.fulfill(fail(403, 'FORBIDDEN', 'You cannot approve a payout you created.'));
    const approveStale = staleStatus(r, row);
    if (approveStale) return r.fulfill(approveStale);
    if (row.status !== 'DRAFT') return r.fulfill(refuse('invalid_state', 'Only a draft payout can be approved.'));
    return r.fulfill(ok<Data<'/admin/payouts/{id}/approve', 'post'>>(update(row.id, { status: 'APPROVED', approved_by: ME, approved_at: '2026-12-09T02:00:00Z', approval_note: (r.request().postDataJSON() as { reason: string }).reason, can_approve: false })));
  });
  await page.route(/\/api\/v1\/admin\/payouts\/[^/]+\/mark-paid$/, (r) => {
    if (gate(r)) return;
    const row = state.payouts.find((p) => p.id === idOf(r))!;
    const paidStale = staleStatus(r, row);
    if (paidStale) return r.fulfill(paidStale);
    if (row.status !== 'APPROVED') return r.fulfill(refuse('invalid_state', 'Only an approved payout can be marked paid.'));
    const { bank_reference } = r.request().postDataJSON() as { bank_reference: string };
    if (bank_reference.toUpperCase() === 'USED-0001') return r.fulfill(fail(422, 'VALIDATION_FAILED', 'Validation failed.', { reason_code: 'reference_in_use', errors: { bank_reference: ['This bank reference is already recorded on another payout.'] } }));
    return r.fulfill(ok<Data<'/admin/payouts/{id}/mark-paid', 'post'>>(update(row.id, { status: 'PAID', paid_at: '2026-12-09T03:00:00Z', bank_reference: bank_reference.toUpperCase() })));
  });
  await page.route(/\/api\/v1\/admin\/payouts\/[^/]+\/cancel$/, (r) => {
    if (gate(r)) return;
    const row = state.payouts.find((p) => p.id === idOf(r))!;
    const cancelStale = staleStatus(r, row, true);
    if (cancelStale) return r.fulfill(cancelStale);
    if (row.status !== 'DRAFT' && row.status !== 'APPROVED') return r.fulfill(refuse('invalid_state', 'This payout is already paid or cancelled.'));
    return r.fulfill(ok<Data<'/admin/payouts/{id}/cancel', 'post'>>(update(row.id, { status: 'CANCELLED', cancelled_at: '2026-12-09T03:00:00Z', cancel_reason: (r.request().postDataJSON() as { reason: string }).reason })));
  });

  const summary = (): Summary => ({
    doctor_profile_id: DOCTOR, account: state.account, withdrawable: { amount: state.withdrawable, currency: 'PHP', completed: state.withdrawable, kept: 0 }, minimum_amount: { amount: 50_000, currency: 'PHP' },
    hold_days_after_completion: 3, account_change_hold_hours: 24,
  });
  await page.route(url.account, (r) => {
    if (r.request().method() === 'PUT') {
      if (gate(r)) return;
      const body = r.request().postDataJSON() as { method: PayoutAccount['method']; bank_code: string; account_name: string; account_number: string };
      state.account = account({ id: '01a1ef01-0000-7000-8000-0000000ac002', method: body.method, bank_code: body.bank_code, account_name: body.account_name, last4: body.account_number.slice(-4), masked_number: `•••• ${body.account_number.slice(-4)}`, set_by: ME });
      return r.fulfill(ok<Data<'/admin/doctors/{doctorProfileId}/payout-account', 'put'>>(state.account!));
    }
    return r.fulfill(r.request().url().includes('missing') ? fail(404, 'NOT_FOUND', 'Doctor not found.') : ok<Summary>(summary()));
  });
  await page.route(url.verify, (r) => {
    if (gate(r)) return;
    const { account_id } = r.request().postDataJSON() as { account_id: string };
    if (!state.account || state.account.id !== account_id) return r.fulfill(refuse('payout_account_changed', 'The doctor\'s payout account has changed since you looked at it. Read the account again and check the new details before verifying.'));
    if (state.account.set_by === ME) return r.fulfill(fail(403, 'FORBIDDEN', 'You cannot verify an account you set.'));
    state.account = { ...state.account, verification_status: 'VERIFIED', verified_by: ME, verified_at: '2026-12-09T02:30:00Z' };
    return r.fulfill(ok<Data<'/admin/doctors/{doctorProfileId}/payout-account/verify', 'post'>>(state.account));
  });
  return state;
}

/** Records the unsafe requests a page sends to the payout endpoints. */
export function writes(page: Page): Request[] {
  const sent: Request[] = [];
  page.on('request', (r) => { if (['POST', 'PUT'].includes(r.method()) && /\/admin\/(payouts|doctors\/[^/]+\/payout-account)/.test(r.url())) sent.push(r); });
  return sent;
}

export const key = (r: Request) => r.headers()['idempotency-key'];
