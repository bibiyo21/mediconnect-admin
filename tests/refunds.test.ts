import { describe, expect, it } from 'vitest';
import { formatReported, hasNoUsableAmount, isSetAside, statusOf, PROOF_MAX_BYTES, refundName, refundWhy, scanProblem, whyNotDecidable, ACTION_REFUSALS, REFUND_REASONS, STATUS, reviewOf, type Refund } from '../src/lib/refunds';
import { waivedFeeText } from '../src/lib/booking-fees';
import { outsideAmount } from '../src/lib/reports';
import { type Part } from './contract';

const refund = (extra: Partial<Refund> = {}) =>
  ({ reason_code: 'SERVICE_ISSUE', system_note: null, amount: { amount: 45_000, currency: 'PHP' }, ...extra } satisfies Part<Refund>) as Refund;

describe('money set aside for Finance', () => {
  it('words why it was set aside, and a cancelled payment has a label', () => {
    expect(refundWhy(refund({ system_note: 'AMOUNT_MISMATCH' }))).toBe('Wrong amount received');
    expect(refundWhy(refund({ system_note: 'DUPLICATE_PAYMENT' }))).toBe('Charge that was not due (a second one, or after a waiver)');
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
    for (const code of ['action_pending', 'amount_received', 'provider_has_refund', 'proof_not_available', 'amount_reported', 'requester_not_eligible', 'new_return']) {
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
  const idle = { status: 'CLOSED' as const, available_actions: [], actions: [] };

  const twice = (returns_on_their_way: number | undefined, outside_books: typeof peso | null = peso) =>
    reviewOf({ review_reason: 'RETURNED_TWICE', outside_books, provider_reported: null, returns_on_their_way, status: 'SUCCEEDED', available_actions: ['HANDLED_OUTSIDE'], actions: [] } satisfies Part<Refund> as unknown as Refund)!.text;

  it('M-3 (6P-10): settle only when nothing is on its way; a missing count also waits', () => {
    for (const text of [twice(1), twice(2), twice(1, null), twice(undefined)]) {
      expect(text).toContain('Do not settle anything yet');
      expect(text).not.toContain('Settle the rest');
    }
    expect(twice(0)).toContain('Settle the rest');
    expect(twice(0)).not.toContain('on its way');
  });

  it('m-3 (6P-10): a handled entry the provider no longer names is not "reported money again"', () => {
    const text = (provider_reported: typeof peso | null) =>
      reviewOf({ review_reason: 'REPORTED_AFTER_HANDLED', provider_reported, returns_on_their_way: 0, ...idle })!.text;
    expect(text(null)).toBe('The provider no longer names an amount for an entry already handled outside MediConnect. Check with the provider.');
    expect(text(peso)).toContain('reported money again');
  });

  it('m-4 (6P-10): not_applicable has no fixed text, so the server\'s reason is shown', () => {
    expect(ACTION_REFUSALS.not_applicable).toBeUndefined();
  });

  it('words a later named amount and a changed amount', () => {
    expect(reviewOf({ review_reason: 'REPORTED_AFTER_CLOSE', provider_reported: peso, returns_on_their_way: 0, ...idle })!.text).toBe('The provider named an amount after this entry was closed.');
    expect(ACTION_REFUSALS.amount_changed).toContain('or it names none any more. Reject this request and ask again');
  });

  it('n-4: an empty currency is named as such', () => {
    expect(formatReported({ amount: 500, currency: '' })).toBe('500, no currency named');
    expect(outsideAmount({ amount: 500, currency: '', formatted: null })).toBe('500, no currency named');
    expect(outsideAmount({ amount: 500, currency: 'PHP', formatted: '₱5.00' })).toBe('₱5.00');
    expect(outsideAmount({ amount: 500, currency: 'XX', formatted: null })).toBe("500 XX (in the currency's smallest unit)");
  });

  it('n-6: a closed entry with a later amount is not "no money"', () => {
    expect(statusOf({ status: 'CLOSED', handled_outside_at: null, provider_reported: peso }).label).toBe('Closed, amount named later');
  });
});

describe('review 6P-11 n-5: "settle the rest" for someone connected to the money', () => {
  const OTHER = 'Someone else must do this: you are connected to the cancellation, the appointment or the money.';
  const text = (over: Partial<Refund>) =>
    reviewOf({ review_reason: 'RETURNED_TWICE', provider_reported: null, returns_on_their_way: 0, status: 'SUCCEEDED', available_actions: [], actions: [], ...over })!.text;

  it('says who must do it when the server offers no way and no request waits', () => {
    expect(text({})).toContain(`record that here. ${OTHER}`);
  });

  it('says nothing about it when something else explains the missing button', () => {
    expect(text({ available_actions: ['HANDLED_OUTSIDE'] })).not.toContain(OTHER);
    expect(text({ actions: [{ status: 'PENDING' } satisfies Part<Refund['actions'][number]> as Refund['actions'][number]] })).not.toContain(OTHER);
    expect(text({ returns_on_their_way: 1 })).not.toContain(OTHER);
    expect(text({ status: 'FAILED' })).not.toContain(OTHER);
  });
});

describe('the refund reason of a booking the clinic never approved', () => {
  it('does not claim the clinic declined: it may have gone unanswered or been cancelled while waiting', () => {
    expect(REFUND_REASONS.BOOKING_NOT_APPROVED).toBe('Booking ended before the clinic approved it');
  });
});

describe('a missed visit and a waived fee (booking fees increment 10)', () => {
  const amount_waived = { amount: 20_000, currency: 'PHP' };

  it('names the reason and says why it cannot be decided, without calling it handled by hand', () => {
    expect(refundWhy(refund({ reason_code: 'PATIENT_NO_SHOW' }))).toBe('Missed visit');
    expect(whyNotDecidable(refund({ reason_code: 'PATIENT_NO_SHOW' }))).toBe('Someone else must decide this refund: you are connected to the visit or the money.');
  });

  it('says what was waived and by whom', () => {
    expect(waivedFeeText({ source: 'POLICY', reason_code: 'FOLLOW_UP', amount_waived })).toBe('₱200.00. By the clinic’s follow-up rule');
    expect(waivedFeeText({ source: 'STAFF', reason_code: 'GOODWILL', amount_waived })).toBe('₱200.00. By a clinic manager: Goodwill');
  });
});
