import type { components } from '@mediconnect/api-client';
import { ApiError } from './api';

export type Refund = components['schemas']['RefundResource'];
export type RefundStatus = Refund['status'];
type Cancellation = NonNullable<Refund['cancellation']>;
type ActionKind = Refund['available_actions'][number];

/** One two-person request on a refund (D-10e, D-10f). The contract types `actions` as `unknown[]`, so the fields are written here from the backend's RefundResource; replace when the contract types them. */
export interface RefundAction {
  id: string;
  action: ActionKind;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  reason: string;
  method: keyof typeof METHODS | null;
  reference: string | null;
  returned_on: string | null;
  proof_scan_status: string | null;
  requested_by: string;
  requested_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  can_approve: boolean;
}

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
};

export const METHODS = { BANK_TRANSFER: 'Bank transfer', E_WALLET: 'E-wallet', CASH: 'Cash', CHECK: 'Check', OTHER: 'Other' } as const;

export const ACTION_STATUS: Record<RefundAction['status'], { label: string; tone: Tone }> = {
  PENDING: { label: 'Waiting for a second person', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
};

/** The 409 `reason_code`s of the two-person actions, in plain words. */
export const ACTION_REFUSALS: Record<string, string> = {
  not_applicable: 'This can no longer be done for this refund.',
  action_pending: 'A request for this refund is already waiting for a second person.',
  amount_received: 'Money was received for this payment, so it cannot be closed. It must be returned.',
  provider_has_refund: 'The payment provider has this refund after all. Nothing else may be sent.',
  proof_not_available: 'The proof has not passed the malware scan.',
  already_decided: 'This request was already decided.',
  payment_not_refundable: 'The payment can no longer be handled here.',
};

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
  LATE_PAYMENT_SLOT_LOST: 'Late payment, time already taken',
  CAPTURE_ON_CANCELLED_BOOKING: 'Payment taken for a cancelled booking',
  PAYMENT_CANCELLED_BY_PAYER: 'Money arrived for a payment the payer had cancelled',
  SERVICE_ISSUE: 'Service issue',
  ADMIN: 'Raised by an administrator',
};

const SET_ASIDE_REASONS: Record<NonNullable<Refund['system_note']>, string> = {
  AMOUNT_MISMATCH: 'Wrong amount received',
  DUPLICATE_PAYMENT: 'Second charge for one booking',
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
    return 'The payment provider reported no usable amount, so there is no sum to return. It cannot be approved or rejected. Check the payment with the payment provider; two Finance people can then close it.';
  }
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

/** The request may or may not have been applied: keep its Idempotency-Key and only ever resend the same decision. */
export function outcomeUnknown(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true; // no readable answer
  if (error.code === 'DEPENDENCY_UNAVAILABLE') return false; // refused before anything was decided
  return error.status >= 500 || error.code === 'IDEMPOTENCY_IN_PROGRESS';
}
