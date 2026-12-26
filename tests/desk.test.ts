import { ApiError } from '@mediconnect/api-client';
import { describe, expect, test } from 'vitest';
import { cancelMoneyText } from '@/lib/appointments';
import { balanceChangedText, deskMoneyMessage, hasMoneyLeft, isBalanceChanged, methodName } from '@/lib/desk';

const refused = (status: number, reason_code: string, message = 'server words') => new ApiError(status, { code: status === 403 ? 'FORBIDDEN' : 'CONFLICT', reason_code, message });

describe('money at the desk', () => {
  test('a refusal is said plainly, also behind a 403', () => {
    expect(deskMoneyMessage(refused(409, 'already_recorded'))).toBe('A discount is already recorded for this visit.');
    expect(deskMoneyMessage(refused(403, 'same_person'))).toBe('You asked for this, so someone else must approve it.');
    expect(deskMoneyMessage(refused(403, 'conflict_of_interest', 'Somebody else must handle money of your own visit or booking.'))).toBe('Somebody else must handle money of your own visit or booking.');
    expect(deskMoneyMessage(refused(403, 'other'))).toBe('You do not have permission to do this.');
  });

  test('a changed rest is told apart and names the new one', () => {
    expect(isBalanceChanged(refused(409, 'balance_changed'))).toBe(true);
    expect(isBalanceChanged(refused(409, 'already_recorded'))).toBe(false);
    expect(balanceChangedText('₱300.00')).toBe('Someone else recorded a payment or discount meanwhile. Nothing was saved. Still to collect is now ₱300.00.');
  });

  test('money is left until what waits or was given back covers the payment', () => {
    const entry = { id: 'p1', amount_collected: 1_000 };
    const refund = (amount: number, status: 'REQUESTED' | 'APPROVED' | 'REJECTED', clinic_payment_id = 'p1') => ({ amount, status, clinic_payment_id });
    expect(hasMoneyLeft(entry, [])).toBe(true);
    expect(hasMoneyLeft(entry, [refund(600, 'APPROVED'), refund(400, 'REQUESTED')])).toBe(false);
    expect(hasMoneyLeft(entry, [refund(1_000, 'REJECTED'), refund(1_000, 'APPROVED', 'p2')])).toBe(true);
  });

  test('how money moved', () => {
    expect(methodName('ONLINE', 'GCASH')).toBe('GCash');
    expect(methodName('CLINIC', 'BANK_TRANSFER')).toBe('Bank transfer');
    expect(methodName('ONLINE', null)).toBeNull();
    expect(methodName('ONLINE', 'NEW_WAY')).toBe('NEW_WAY');
  });

  test('a cancel that counts as the patient’s names the fee, whatever the reason, and only where money was paid online', () => {
    const visit = { payer_type: 'SELF_PAY' as const, fee: { amount: 50_000, currency: 'PHP' }, reservation_fee_waived_by_clinic: false, cancels_as_patient: true };
    const patient = 'This counts as a cancel by the patient. The reservation fee may be kept under the terms the patient accepted.';
    expect(cancelMoneyText(visit, 'SCHEDULE_CONFLICT')).toBe(patient);
    expect(cancelMoneyText(visit, 'OTHER')).toBe(patient);
    expect(cancelMoneyText(visit, '')).toBeNull();
    expect(cancelMoneyText({ ...visit, due_at_clinic: { amount: 50_000, currency: 'PHP' } }, 'OTHER')).toBeNull();
  });
});
