import type { components } from '@mediconnect/api-client';
import { ApiError } from './api';

export type Refund = components['schemas']['RefundResource'];
export type RefundStatus = Refund['status'];
type Cancellation = NonNullable<Refund['cancellation']>;
type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const STATUS: Record<RefundStatus, { label: string; tone: Tone }> = {
  REQUESTED: { label: 'Waiting for approval', tone: 'warning' },
  APPROVED: { label: 'Approved, not yet sent', tone: 'info' },
  PROCESSING: { label: 'Sent, not yet confirmed', tone: 'info' },
  SUCCEEDED: { label: 'Refunded', tone: 'success' },
  FAILED: { label: 'Refund failed', tone: 'error' },
  REJECTED: { label: 'Rejected', tone: 'neutral' },
};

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
    return 'The payment provider reported no usable amount, so there is no sum to return. Nobody can approve or reject this entry; it stays in the list. Check the payment with the payment provider.';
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
