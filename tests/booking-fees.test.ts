import { describe, expect, it } from 'vitest';
import { ApiError } from '@mediconnect/api-client';
import { canWaive, expiryText, paidOnlineText, waivedText, waiverRefusal, WAIVER_REASONS } from '../src/lib/booking-fees';

const money = (amount: number) => ({ amount, currency: 'PHP' });

describe('who may be offered the waiver', () => {
  it('only where the server offers it', () => {
    // `waive_fee` is sent by the server and left out of the published list, so the list is passed as plain strings.
    expect(canWaive({ allowed_actions: ['cancel', 'waive_fee'] })).toBe(true);
    expect(canWaive({ allowed_actions: ['cancel'] })).toBe(false);
  });

  it('every listed reason has words', () => {
    expect(Object.keys(WAIVER_REASONS)).toEqual(['FOLLOW_UP_VISIT', 'ONLINE_PAYMENT_NOT_POSSIBLE', 'CLINIC_ERROR', 'GOODWILL', 'OTHER']);
  });
});

describe('a refused waiver', () => {
  const error = (status: number, code: string, reason?: string, current?: string) =>
    new ApiError(status, { success: false, message: 'x', code, ...(reason ? { reason_code: reason } : {}), errors: current ? { current_status: [current] } : {} } as never);

  it('says whether an earlier try may be the cause', () => {
    const e = error(409, 'INVALID_STATE_TRANSITION', 'already_waived', 'CONFIRMED');
    expect(waiverRefusal(e, false)?.text).toBe('The reservation fee of this booking was already waived or reduced. Your request changed nothing.');
    expect(waiverRefusal(e, true)?.text).toBe('The reservation fee of this booking was already waived or reduced. Your earlier request may be what changed it.');
  });

  it('is not said for what can be sent again or is not known', () => {
    expect(waiverRefusal(error(409, 'CONCURRENT_MODIFICATION'), false)).toBeNull();
    expect(waiverRefusal(error(500, 'SERVER_ERROR'), false)).toBeNull();
    expect(waiverRefusal(new TypeError('offline'), false)).toBeNull();
  });
});

describe('money paid online on a booking that waits for the clinic', () => {
  const waits = { status: 'PENDING_CONFIRMATION' as const };
  it('is said as the API shows it to this role', () => {
    expect(paidOnlineText({ ...waits, paid_online: money(10_000) })).toBe('The patient has paid ₱100.00 online.');
    expect(paidOnlineText({ ...waits, paid_online: null })).toBe('The patient paid online. Your account does not show the amount.');
  });

  it('is not said where nothing is paid online, or the booking does not wait', () => {
    expect(paidOnlineText(waits)).toBeNull();
    expect(paidOnlineText({ ...waits, paid_online: money(0) })).toBeNull();
    expect(paidOnlineText({ status: 'CONFIRMED', paid_online: money(10_000) })).toBeNull();
  });
});

describe('the waived line', () => {
  it('names what is due at the clinic only while the visit can take place', () => {
    expect(waivedText({ status: 'CONFIRMED', due_at_clinic: money(50_000) })).toBe('Waived by clinic staff. Nothing was to be paid online. Due at the clinic: ₱500.00.');
    expect(waivedText({ status: 'NO_SHOW', due_at_clinic: money(0) })).toBe('Waived by clinic staff. Nothing was to be paid online.');
    expect(waivedText({ status: 'COMPLETED', due_at_clinic: money(0) })).toBe('Waived by clinic staff. Nothing was to be paid online.');
  });
});

describe('why a booking expired', () => {
  it('is said only for an expired booking with a reason', () => {
    expect(expiryText({ status: 'EXPIRED', expiry_reason: 'CLINIC_DID_NOT_ANSWER' })).toContain('Nobody answered in time.');
    expect(expiryText({ status: 'EXPIRED' })).toBeNull();
  });
});
