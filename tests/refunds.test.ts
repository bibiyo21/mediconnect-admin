import { describe, expect, it } from 'vitest';
import { formatReported, hasNoUsableAmount, isSetAside, statusOf, PROOF_MAX_BYTES, refundName, refundWhy, scanProblem, whyNotDecidable, ACTION_REFUSALS, REFUND_REASONS, STATUS, reviewOf, type Refund } from '../src/lib/refunds';
import { outsideAmount } from '../src/lib/reports';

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
    expect(whyNotDecidable(zero)).toContain('It cannot be approved or rejected');
  });

  it('a refusal of a decidable refund is about the person; the rest are manual', () => {
    expect(isSetAside(refund())).toBe(false);
    expect(whyNotDecidable(refund({ system_note: 'DUPLICATE_PAYMENT' }))).toContain('Someone else must');
    expect(whyNotDecidable(refund({ reason_code: 'PATIENT_CANCELLATION' }))).toContain('Someone else must');
    expect(whyNotDecidable(refund())).toContain('handled manually');
  });
});

describe('two-person actions (D-10e, D-10f)', () => {
  it('a closed entry is not called refunded', () => {
    expect(STATUS.CLOSED.label).toBe('Closed, no money');
  });

  it('every new 409 reason_code has a plain message', () => {
    for (const code of ['not_applicable', 'action_pending', 'amount_received', 'provider_has_refund', 'proof_not_available', 'amount_reported', 'requester_not_eligible', 'new_return']) {
      expect(ACTION_REFUSALS[code]).toBeTruthy();
    }
  });

  it('only a clean proof is free of a warning', () => {
    expect(scanProblem('CLEAN')).toBeNull();
    expect(scanProblem(null)).toBeNull();
    expect(scanProblem('PENDING_SCAN')).toContain('still being scanned');
    expect(scanProblem('QUARANTINED')).toContain('malware was found');
    expect(scanProblem('SCAN_FAILED')).toContain('could not be scanned');
  });
});

describe('review and handled outside (D-10g)', () => {
  it('a handled entry is not called closed with no money', () => {
    expect(statusOf({ status: 'CLOSED', handled_outside_at: '2026-12-23T00:00:00Z', provider_reported: null }).label).toBe('Closed, handled outside');
    expect(statusOf({ status: 'CLOSED', handled_outside_at: null, provider_reported: null }).label).toBe('Closed, no money');
  });

  it('an amount in another currency is not divided', () => {
    expect(formatReported({ amount: 12_345, currency: 'PHP' })).toBe('₱123.45');
    expect(formatReported({ amount: 500, currency: 'JPY' })).toContain('500 JPY');
  });

  it('a named amount says why a zero entry cannot be closed', () => {
    const zero = refund({ system_note: 'AMOUNT_MISMATCH', amount: { amount: 0, currency: 'PHP' }, provider_reported: { amount: 1, currency: 'USD' } });
    expect(whyNotDecidable(zero)).toContain('named an amount');
  });

  it('the proof limit is the server\'s 10240 KB', () => {
    expect(PROOF_MAX_BYTES).toBe(10_485_760);
  });
});

describe('review 6P-9, client findings', () => {
  const peso = { amount: 50_000, currency: 'PHP' };

  it('M-2: a second return still on its way says to wait, not to settle', () => {
    const waiting = reviewOf({ review_reason: 'RETURNED_TWICE', outside_books: null })!.text;
    expect(waiting).toContain('Do not settle anything yet');
    expect(waiting).not.toContain('Settle the rest');
    expect(reviewOf({ review_reason: 'RETURNED_TWICE', outside_books: peso })!.text).toContain('Settle the rest');
  });

  it('words a later named amount and a changed amount', () => {
    expect(reviewOf({ review_reason: 'REPORTED_AFTER_CLOSE', outside_books: peso })!.text).toBe('The provider named an amount after this entry was closed.');
    expect(ACTION_REFUSALS.amount_changed).toContain('Reject this request and ask again');
  });

  it('n-4: an empty currency is named as such', () => {
    expect(formatReported({ amount: 500, currency: '' })).toBe('500, no currency named');
    expect(outsideAmount({ amount: 500, formatted: null })).toBe('500, no currency named');
    expect(outsideAmount({ amount: 500, formatted: '₱5.00' })).toBe('₱5.00');
  });

  it('n-6: a closed entry with a later amount is not "no money"', () => {
    expect(statusOf({ status: 'CLOSED', handled_outside_at: null, provider_reported: peso }).label).toBe('Closed, amount named later');
  });
});
