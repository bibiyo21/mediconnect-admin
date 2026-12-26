import { ApiError } from '@/lib/api';
import { afterAction, canComplete, cancelMoneyText, cancelRefusal, completeRefusalText, noShowRefusalText, offersCancel, type AppointmentDetail } from '@/lib/appointments';
import { describe, expect, it } from 'vitest';
import { type Schema } from './contract';

const refusal = (status: number, code: string, errors: Record<string, string[]> = {}) => new ApiError(status, { message: 'm', code, errors });

describe('canComplete', () => {
  it('shows the action only when the API offers it', () => {
    expect(canComplete({ allowed_actions: ['check_in', 'no_show'] })).toBe(false);
    expect(canComplete({ allowed_actions: ['no_show', 'complete'] satisfies Schema<'AppointmentDetailResource'>['allowed_actions'] })).toBe(true);
    expect(canComplete({ allowed_actions: [] })).toBe(false);
    expect(canComplete(null)).toBe(false);
  });
});

describe('completeRefusalText', () => {
  it.each([
    ['not_completable', 'CONFIRMED', 'This visit is now confirmed.'],
    ['appointment_status_changed', 'COMPLETED', 'This visit is now completed.'],
    ['not_completable', 'NO_SHOW', 'This visit is now no-show.'],
  ])('names the status now (%s, %s)', (_reason, current, text) => {
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION', { current_status: [current] }))).toBe(text);
  });

  it('says an online visit is completed by ending the consultation', () => {
    const error = new ApiError(409, { message: 'm', code: 'INVALID_STATE_TRANSITION', errors: { current_status: ['IN_PROGRESS'] }, reason_code: 'end_consultation' });
    expect(completeRefusalText(error)).toContain('when the doctor ends the consultation');
  });

  it('returns null for anything else', () => {
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION'))).toBeNull();
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION', { current_status: ['SOMETHING'] }))).toBeNull();
    expect(completeRefusalText(refusal(409, 'CONCURRENT_MODIFICATION', { current_status: ['CONFIRMED'] }))).toBeNull();
    expect(completeRefusalText(refusal(403, 'FORBIDDEN'))).toBeNull();
    expect(completeRefusalText(refusal(422, 'VALIDATION_FAILED', { expected_status: ['bad'] }))).toBeNull();
    expect(completeRefusalText(new Error('network'))).toBeNull();
  });
});

describe('a no-show for an online visit', () => {
  it('join_not_proven gets plain words; other refusals do not', () => {
    expect(noShowRefusalText(new ApiError(409, { message: 'm', code: 'INVALID_STATE_TRANSITION', reason_code: 'join_not_proven' }))).toContain('online visit');
    expect(noShowRefusalText(refusal(409, 'INVALID_STATE_TRANSITION'))).toBeNull();
  });
});

describe('offersCancel', () => {
  it('needs the action, and leaves a request that waits for the clinic to Decline', () => {
    expect(offersCancel({ allowed_actions: ['cancel'], status: 'CONFIRMED' })).toBe(true);
    expect(offersCancel({ allowed_actions: ['cancel'], status: 'PENDING_PAYMENT' })).toBe(true);
    expect(offersCancel({ allowed_actions: ['cancel'], status: 'PENDING_CONFIRMATION' })).toBe(false);
    expect(offersCancel({ allowed_actions: ['check_in'], status: 'CONFIRMED' })).toBe(false);
    expect(offersCancel(null)).toBe(false);
  });
});

describe('cancelMoneyText', () => {
  const visit = { payer_type: 'SELF_PAY', fee: { amount: 50_000, currency: 'PHP' }, reservation_fee_waived_by_clinic: false } as const;
  const money = { amount: 50_000, currency: 'PHP' };
  it('says it by reason on a visit that could have been paid online', () => {
    expect(cancelMoneyText(visit, 'CLINIC_CLOSED')).toBe('If the patient paid online, a refund request goes to MediConnect Finance.');
    expect(cancelMoneyText(visit, 'OTHER')).toBe('If the patient paid online, a refund request goes to MediConnect Finance.');
    expect(cancelMoneyText(visit, 'PATIENT_REQUEST')).toBe('This counts as a cancel by the patient. The reservation fee may be kept under the terms the patient accepted.');
    // A reservation fee paid online, the rest at the clinic.
    expect(cancelMoneyText({ ...visit, due_at_clinic: money, paid_online: money }, 'OTHER')).not.toBeNull();
    // A role that sees no amounts gets null, not a missing key.
    expect(cancelMoneyText({ ...visit, due_at_clinic: money, paid_online: null }, 'OTHER')).not.toBeNull();
  });
  it('says nothing before a reason, or where nothing is paid online', () => {
    expect(cancelMoneyText(visit, '')).toBeNull();
    expect(cancelMoneyText({ ...visit, payer_type: 'HMO' }, 'OTHER')).toBeNull();
    expect(cancelMoneyText({ ...visit, fee: { amount: 0, currency: 'PHP' } }, 'OTHER')).toBeNull();
    expect(cancelMoneyText({ ...visit, due_at_clinic: money }, 'PATIENT_REQUEST')).toBeNull();
    expect(cancelMoneyText({ ...visit, reservation_fee_waived_by_clinic: true }, 'OTHER')).toBeNull();
  });
});

describe('a refused cancel', () => {
  it('is left to the read where only the status can say why', () => {
    expect(cancelRefusal(refusal(409, 'INVALID_STATE_TRANSITION'), false)?.text).toBe('This visit can no longer be cancelled: it is already cancelled, or it has started. Your request changed nothing.');
    expect(cancelRefusal(refusal(409, 'CONCURRENT_MODIFICATION'), false)).toBeNull();
    expect(cancelRefusal(refusal(503, 'SERVER_ERROR'), false)).toBeNull();
    expect(cancelRefusal(refusal(403, 'MFA_REQUIRED'), false)).toMatchObject({ twoStep: true });
    expect(cancelRefusal(refusal(403, 'FORBIDDEN'), true)?.text).toContain('Your earlier request may be what changed it.');
  });
  it('names what the visit is once it has been read again', () => {
    const before = { status: 'CONFIRMED' } as AppointmentDetail;
    const after = (status: AppointmentDetail['status']) => afterAction({ kind: 'cancel', before, retried: false }, 'As sent.', { ...before, status }).text;
    expect(after('CANCELLED')).toBe('This visit is already cancelled. Your request changed nothing.');
    expect(after('NO_SHOW')).toBe('This visit is now no-show, so it cannot be cancelled. Your request changed nothing.');
    expect(after('CONFIRMED')).toBe('As sent.');
  });
});
