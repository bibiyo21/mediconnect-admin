import type { components } from '@mediconnect/api-client';
import { ApiError } from './api';

export type Refund = components['schemas']['RefundResource'];
export type RefundStatus = Refund['status'];
type Cancellation = NonNullable<Refund['cancellation']>;
type ActionKind = Refund['available_actions'][number];

/** One two-person request on a refund (D-10e, D-10f, D-10g). */
export type RefundAction = Refund['actions'][number];
export type ReviewReason = NonNullable<Refund['review_reason']>;

type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const STATUS: Record<RefundStatus, { label: string; tone: Tone }> = {
  REQUESTED: { label: 'Waiting for approval', tone: 'warning' },
  APPROVED: { label: 'Approved, not yet sent', tone: 'info' },
  PROCESSING: { label: 'Sent, not yet confirmed', tone: 'info' },
  SUCCEEDED: { label: 'Refunded', tone: 'success' },
  FAILED: { label: 'Refund failed', tone: 'error' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
  CLOSED: { label: 'Closed, no money', tone: 'neutral' },
};

export const ACTIONS: Record<ActionKind, { name: string; ask: string; effect: string }> = {
  CLOSE: {
    name: 'Close without money', ask: 'Ask to close this entry',
    effect: 'Closes the entry with no money returned, because no usable amount was reported. Check with the payment provider first.',
  },
  RESEND: {
    name: 'Send again', ask: 'Ask to send again',
    effect: 'Sends the refused refund to the payment provider again. It is refunded only when the provider confirms.',
  },
  MANUAL_RETURN: {
    name: 'Manual return', ask: 'Record a manual return',
    effect: 'Records that the full amount was already sent back another way. Attach proof of the transfer.',
  },
  HANDLED_OUTSIDE: {
    name: 'Handled outside', ask: 'Record it as handled outside',
    effect: 'Only records what was already settled outside MediConnect. It moves no money, sends nothing to the payment provider and changes no balance.',
  },
};

/** `method` is free text in the contract; an unknown one is shown as it is. */
export const methodName = (method: string) => (METHODS as Record<string, string>)[method] ?? method;

/** Why the server flagged a refund (`review_reason`). */
export const REVIEW_REASONS: Record<ReviewReason, { label: string; text: string }> = {
  RETURNED_TWICE: {
    label: 'Returned more than once',
    text: 'The money appears to have gone back more than once. The books record one return. Settle the rest outside MediConnect, then record that here.',
  },
  UNCONFIRMED: { label: 'Not confirmed in time', text: 'The payment provider has not confirmed this refund in time. Check with the provider whether the money was returned.' },
  REFUSED: { label: 'Refused by the provider', text: 'The payment provider refused this refund. No money has been returned.' },
  PROVIDER_NOT_CONFIGURED: { label: 'Provider not set up', text: 'The payment provider for this payment is not set up, so nothing can be sent to it.' },
  DOCTOR_ALREADY_PAID: { label: 'Held back: doctor payout', text: 'The doctor\'s share may already be in a payout, so this refund was held back. Check the payout.' },
  DOCTOR_PAYABLE_NEGATIVE: { label: 'Doctor balance below zero', text: 'This refund left the doctor\'s balance below zero. The balance must be reconciled.' },
  REJECTION_RECORDED: { label: 'Rejection recorded', text: 'A rejection was recorded. The money has not been returned.' },
  REPORTED_AFTER_HANDLED: {
    label: 'Reported again after it was handled',
    text: 'The payment provider reported money again for an entry already handled outside MediConnect. Nothing was booked. Check with the provider.',
  },
  REPORTED_AFTER_CLOSE: { label: 'Amount named after closing', text: 'The provider named an amount after this entry was closed.' },
};

/**
 * The wording for a flagged refund. "Returned more than once" says to settle only when the server says nothing is on
 * its way (a missing count also waits), and someone the server offers no way to do so is told why; a handled entry the
 * provider names no amount for is not "reported money again".
 */
export function reviewOf({ review_reason, provider_reported, returns_on_their_way, status, available_actions, actions }: Pick<Refund, 'review_reason' | 'provider_reported' | 'returns_on_their_way' | 'status' | 'available_actions' | 'actions'>) {
  if (!review_reason) return null;
  const why = REVIEW_REASONS[review_reason];
  if (review_reason === 'RETURNED_TWICE' && returns_on_their_way !== 0) {
    return { ...why, text: 'A second return may be on its way. Do not settle anything yet. MediConnect keeps asking the provider.' };
  }
  // Nothing is on its way and no request waits, so only being connected keeps the server from offering to record it.
  if (review_reason === 'RETURNED_TWICE' && status === 'SUCCEEDED' && available_actions.length === 0 && !actions.some((a) => a.status === 'PENDING')) {
    return { ...why, text: `${why.text} Someone else must do this: you are connected to the cancellation, the appointment or the money.` };
  }
  if (review_reason === 'REPORTED_AFTER_HANDLED' && !provider_reported) {
    return { ...why, text: 'The provider no longer names an amount for an entry already handled outside MediConnect. Check with the provider.' };
  }
  return why;
}

export const METHODS = { BANK_TRANSFER: 'Bank transfer', E_WALLET: 'E-wallet', CASH: 'Cash', CHECK: 'Check', OTHER: 'Other' } as const;

export const ACTION_STATUS: Record<RefundAction['status'], { label: string; tone: Tone }> = {
  PENDING: { label: 'Waiting for a second person', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
};

/** The 409 `reason_code`s of the two-person actions, in plain words. */
export const ACTION_REFUSALS: Record<string, string> = {
  action_pending: 'A request for this refund is already waiting for a second person.',
  amount_received: 'Money was received for this payment, so it cannot be closed. It must be returned.',
  provider_has_refund: 'The payment provider has this refund after all. Nothing else may be sent.',
  proof_not_available: 'The proof has not passed the malware scan.',
  already_decided: 'This request was already decided.',
  payment_not_refundable: 'The payment can no longer be handled here.',
  amount_reported: 'The payment provider has named an amount for this entry, so it cannot be closed.',
  requester_not_eligible: 'The person who made this request may no longer ask for it. Reject it, and let someone else ask again.',
  new_return: 'Another return appeared. Reject this request and ask again.',
  amount_changed: 'The amount the provider names has changed, or it names none any more. Reject this request and ask again.',
};

export const PROOF_MAX_BYTES = 10 * 1024 * 1024;

/** What a proof's scan state means for Finance; a clean one needs no words. */
export function scanProblem(status: string | null): string | null {
  if (status === 'CLEAN' || status === null) return null;
  if (status === 'PENDING_SCAN') return 'The proof is still being scanned for malware. It cannot be downloaded or approved yet. Refresh in a moment.';
  if (status === 'QUARANTINED') return 'The proof was blocked: malware was found. It cannot be downloaded or approved. Reject this request and record the return again with a clean file.';
  return 'The proof could not be scanned. It cannot be downloaded or approved. Refresh later, or reject this request and record the return again.';
}

export const REFUND_REASONS: Record<Refund['reason_code'], string> = {
  PATIENT_CANCELLATION: 'Patient cancellation',
  DOCTOR_CANCELLATION: 'Doctor or clinic cancellation',
  PATIENT_NO_SHOW: 'Missed visit',
  LATE_PAYMENT_SLOT_LOST: 'Payment came too late to confirm the booking',
  CAPTURE_ON_CANCELLED_BOOKING: 'Payment taken for a cancelled booking',
  PAYMENT_CANCELLED_BY_PAYER: 'Money arrived for a payment the payer had cancelled',
  // Also a request nobody answered, or one cancelled while it waited.
  BOOKING_NOT_APPROVED: 'Booking ended before the clinic approved it',
  SERVICE_ISSUE: 'Service issue',
  ADMIN: 'Raised by an administrator',
};

const SET_ASIDE_REASONS: Record<NonNullable<Refund['system_note']>, string> = {
  AMOUNT_MISMATCH: 'Wrong amount received',
  DUPLICATE_PAYMENT: 'Charge that was not due (a second one, or after a waiver)',
};

/** Money set aside for Finance (D-10d): it can only be returned in full, never dismissed. */
export const isSetAside = (refund: Refund) => Boolean(refund.system_note);
/** Set aside with no sum the provider could report: there is nothing to send back. */
export const hasNoUsableAmount = (refund: Refund) => isSetAside(refund) && refund.amount.amount === 0;
export const refundWhy = (refund: Refund) => (refund.system_note ? SET_ASIDE_REASONS[refund.system_note] : REFUND_REASONS[refund.reason_code]);
export const refundName = (refund: Refund) => (hasNoUsableAmount(refund) ? 'refund with no usable amount' : `${formatMoney(refund.amount)} refund`);

/** Why the server offers no decision (`can_decide` false on a waiting refund). The server decides; this only words it. */
export function whyNotDecidable(refund: Refund): string {
  if (hasNoUsableAmount(refund)) {
    if (refund.provider_reported) {
      return 'The payment provider named an amount that cannot be booked, so it cannot be approved, rejected or closed. Settle it outside MediConnect; two Finance people can then record that.';
    }
    return 'The payment provider reported no usable amount, so there is no sum to return. It cannot be approved or rejected. Check the payment with the payment provider; two Finance people can then close it.';
  }
  // A missed visit has no cancellation to be connected to.
  if (refund.reason_code === 'PATIENT_NO_SHOW' && !isSetAside(refund)) return 'Someone else must decide this refund: you are connected to the visit or the money.';
  return isSetAside(refund) || refund.reason_code === 'PATIENT_CANCELLATION' || refund.reason_code === 'DOCTOR_CANCELLATION'
    ? 'Someone else must decide this refund: you are connected to the cancellation, the appointment or the money.'
    : 'This refund is handled manually and cannot be decided here.';
}

export const CANCELLED_BY: Record<NonNullable<Cancellation['cancelled_by']>, string> = {
  PATIENT: 'Patient', DOCTOR: 'Doctor', CLINIC: 'Clinic', SYSTEM: 'System',
};

export const CANCEL_REASONS: Record<NonNullable<Cancellation['reason']>, string> = {
  SCHEDULE_CONFLICT: 'Schedule conflict',
  NO_LONGER_NEEDED: 'No longer needed',
  BOOKED_BY_MISTAKE: 'Booked by mistake',
  DOCTOR_UNAVAILABLE: 'Doctor unavailable',
  CLINIC_CLOSED: 'Clinic closed',
  PATIENT_REQUEST: 'Patient asked the clinic',
  OTHER: 'Other',
};

export const ELIGIBILITY: Record<NonNullable<Cancellation['refund_eligibility']>, string> = {
  FULL: 'Full refund', PARTIAL: 'Partial refund', NONE: 'No refund',
};

/** Amounts are integer centavos (D-18). */
export function formatMoney({ amount, currency }: Refund['amount']): string {
  return new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(amount / 100);
}

/** An amount the provider named. Another currency may not count in hundredths, so it is shown as received. */
export const formatReported = (money: Refund['amount']) => {
  if (!money.currency) return `${money.amount}, no currency named`;
  return money.currency === 'PHP' ? formatMoney(money) : `${money.amount} ${money.currency} (in the currency's smallest unit)`;
};

/** A closed entry that Finance settled elsewhere, or that the provider later named an amount for, is not one with "no money". */
export const statusOf = (refund: Pick<Refund, 'status' | 'handled_outside_at' | 'provider_reported'>) => {
  if (refund.status !== 'CLOSED') return STATUS[refund.status];
  if (refund.handled_outside_at) return { label: 'Closed, handled outside', tone: STATUS.CLOSED.tone };
  return refund.provider_reported ? { label: 'Closed, amount named later', tone: 'warning' as const } : STATUS.CLOSED;
};

/** A 5xx. Beside "we do not know if it went through", "please try again" says nothing more. */
export const serverFailed = (error: unknown) => error instanceof ApiError && error.code !== 'DEPENDENCY_UNAVAILABLE' && (error.status >= 500 || error.code === 'SERVER_ERROR');

/** The request may or may not have been applied: keep its Idempotency-Key and only ever resend the same decision. */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true; // no readable answer
  if (error.code === 'DEPENDENCY_UNAVAILABLE') return false; // refused before anything was decided
  return error.status >= 500 || error.code === 'IDEMPOTENCY_IN_PROGRESS';
}
