/**
 * Reservation fees at the desk (booking fees increment 17): the staff waiver, what was paid online on a booking that waits for the
 * clinic, and why one expired. The server decides who may waive and judges every waiver; this only reads and words what it says.
 */
import { ApiError } from '@mediconnect/api-client';
import type { components } from '@mediconnect/api-client';
import { APPOINTMENT_STATUS, type Appointment, type AppointmentDetail, type AppointmentStatus } from './appointments';
import type { Refusal } from './approvals';
import { formatMoney, type Refund } from './refunds';

export type FeeWaiverReason = components['schemas']['FeeWaiverReason'];

export const WAIVER_REASONS: Record<FeeWaiverReason, string> = {
  FOLLOW_UP_VISIT: 'Follow-up visit',
  ONLINE_PAYMENT_NOT_POSSIBLE: 'The patient cannot pay online',
  CLINIC_ERROR: 'Clinic mistake',
  GOODWILL: 'Goodwill',
  OTHER: 'Other',
};

/** On a refund: how much was waived and by whom, so Finance sees why the amount paid is not the visit's fee. */
export function waivedFeeText({ source, reason_code, amount_waived }: NonNullable<Refund['fee_waiver']>): string {
  // FOLLOW_UP is the rule's own code and needs no second wording; a manager picks one of the others.
  const by = source === 'POLICY' ? 'By the clinic’s follow-up rule' : `By a clinic manager${reason_code === 'FOLLOW_UP' ? '' : `: ${WAIVER_REASONS[reason_code]}`}`;
  return `${formatMoney(amount_waived)}. ${by}`;
}

export const canWaive = (a: Pick<AppointmentDetail, 'allowed_actions'>): boolean => a.allowed_actions.includes('waive_fee');

/**
 * A definite "no" to a waiver, in plain words; null when the answer is not known or the same request can simply be sent again.
 * `retried`: an earlier try got no answer, so a refusal may be caused by that try.
 */
export function waiverRefusal(error: unknown, retried: boolean): Refusal | null {
  if (!(error instanceof ApiError)) return null;
  const refusal = (why: string, tone: Refusal['tone'] = 'warning'): Refusal => ({ tone, text: `${why} ${retried ? 'Your earlier request may be what changed it.' : 'Your request changed nothing.'}` });
  if (error.code === 'MFA_REQUIRED') return { ...refusal('Set up two-step sign-in before you waive a fee.'), twoStep: true };
  if (error.status === 403) return refusal('You cannot waive this fee. A manager cannot waive it for their own booking, one they made, or one for someone they act for.');
  if (error.status === 404) return refusal('This booking cannot be changed from your account, or waiving is not available now.');
  if (error.status !== 409 || error.code !== 'INVALID_STATE_TRANSITION') return null;
  const current = error.errors.current_status?.[0];
  switch (error.reasonCode) {
    case 'already_waived':
      return refusal('The reservation fee of this booking was already waived or reduced.', 'info');
    case 'not_awaiting_payment':
      return refusal(current && current in APPOINTMENT_STATUS
        ? `This booking is no longer waiting for a payment: it is now ${APPOINTMENT_STATUS[current as AppointmentStatus].label.toLowerCase()}.`
        : 'This booking is no longer waiting for a payment.', 'info');
    case 'hold_expired':
      return refusal('The time held for this booking has ended, so the fee can no longer be waived. The patient can book again.');
    case 'appointment_started':
      return refusal('This visit has already started, so the fee can no longer be waived.');
    case 'nothing_to_waive':
      return refusal('This booking has no reservation fee that can be waived.');
    default:
      return refusal('The fee of this booking can no longer be waived.');
  }
}

/**
 * Said on a booking that waits for the clinic and was paid online; null where nothing was. The API leaves `paid_online` out where
 * nothing is paid online, and sends null to a role that may not see amounts.
 */
export function paidOnlineText(a: Pick<Appointment, 'status' | 'paid_online'>): string | null {
  if (a.status !== 'PENDING_CONFIRMATION' || a.paid_online === undefined) return null;
  if (a.paid_online === null) return 'The patient paid online. Your account does not show the amount.';
  return a.paid_online.amount > 0 ? `The patient has paid ${formatMoney(a.paid_online)} online.` : null;
}

export const RETURNED_TEXT = 'If it is declined or nobody answers in time, all of it is returned automatically.';

/** The line of a booking whose fee the clinic's staff waived. Neither why nor who is told by the API. */
export function waivedText({ status, due_at_clinic: due }: Pick<Appointment, 'status' | 'due_at_clinic'>): string {
  const off = status === 'CANCELLED' || status === 'EXPIRED' || status === 'NO_SHOW';
  return `Waived by clinic staff. Nothing was to be paid online.${!off && due && due.amount > 0 ? ` Due at the clinic: ${formatMoney(due)}.` : ''}`;
}

const EXPIRY: Record<NonNullable<Appointment['expiry_reason']>, string> = {
  CLINIC_DID_NOT_ANSWER: 'Nobody answered in time.',
  PAYMENT_TOO_LATE_FOR_CLINIC: 'The payment came too late for the clinic to answer.',
};

export const expiryText = (a: Pick<Appointment, 'status' | 'expiry_reason'>): string | null =>
  a.status === 'EXPIRED' && a.expiry_reason ? `${EXPIRY[a.expiry_reason]} Anything paid online is returned in full.` : null;
