import { describe, expect, it } from 'vitest';
import { hasNoUsableAmount, isSetAside, refundName, refundWhy, whyNotDecidable, REFUND_REASONS, type Refund } from '../src/lib/refunds';

const refund = (extra: Partial<Refund> = {}) =>
  ({ reason_code: 'SERVICE_ISSUE', system_note: null, amount: { amount: 45_000, currency: 'PHP' }, ...extra }) as Refund;

describe('money set aside for Finance', () => {
  it('words why it was set aside, and a cancelled payment has a label', () => {
    expect(refundWhy(refund({ system_note: 'AMOUNT_MISMATCH' }))).toBe('Wrong amount received');
    expect(refundWhy(refund({ system_note: 'DUPLICATE_PAYMENT' }))).toBe('Second charge for one booking');
    expect(refundWhy(refund())).toBe('Service issue');
    expect(REFUND_REASONS.PAYMENT_CANCELLED_BY_PAYER).toContain('had cancelled');
  });

  it('a zero entry has no amount to show and says why nobody can decide it', () => {
    const zero = refund({ system_note: 'AMOUNT_MISMATCH', amount: { amount: 0, currency: 'PHP' } });
    expect(hasNoUsableAmount(zero)).toBe(true);
    expect(refundName(zero)).toBe('refund with no usable amount');
    expect(whyNotDecidable(zero)).toContain('Nobody can approve or reject');
  });

  it('a refusal of a decidable refund is about the person; the rest are manual', () => {
    expect(isSetAside(refund())).toBe(false);
    expect(whyNotDecidable(refund({ system_note: 'DUPLICATE_PAYMENT' }))).toContain('Someone else must');
    expect(whyNotDecidable(refund({ reason_code: 'PATIENT_CANCELLATION' }))).toContain('Someone else must');
    expect(whyNotDecidable(refund())).toContain('handled manually');
  });
});
