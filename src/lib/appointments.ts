import type { components } from '@mediconnect/api-client';
import { ApiError } from '@mediconnect/api-client';

export type Appointment = components['schemas']['AppointmentResource'];
export type AppointmentDetail = components['schemas']['AppointmentDetailResource'];
export type AppointmentStatus = Appointment['status'];
type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const APPOINTMENT_STATUS: Record<AppointmentStatus, { label: string; tone: Tone }> = {
  PENDING_PAYMENT: { label: 'Waiting for payment', tone: 'warning' },
  PENDING_CONFIRMATION: { label: 'Waiting for confirmation', tone: 'warning' },
  CONFIRMED: { label: 'Confirmed', tone: 'success' },
  CHECKED_IN: { label: 'Checked in', tone: 'info' },
  IN_PROGRESS: { label: 'In progress', tone: 'info' },
  COMPLETED: { label: 'Completed', tone: 'neutral' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
  NO_SHOW: { label: 'No-show', tone: 'error' },
  INTERRUPTED: { label: 'Interrupted', tone: 'warning' },
};

export const patientName = (a: Appointment) => `${a.patient.first_name} ${a.patient.last_name}`.trim();

/** YYYY-MM-DD today, in the platform's time zone. */
export const manilaToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The API offers "complete" only to the treating doctor or clinic staff of the location, and only while the patient is
 * checked in or being seen, and not before the booked start (an earlier try is refused with 409 too_early).
 */
export const canComplete = (a: Pick<AppointmentDetail, 'allowed_actions'> | null | undefined): boolean =>
  Boolean(a?.allowed_actions.includes('complete'));

/**
 * A completion refused because the appointment is no longer what the page showed (409 with `errors.current_status`):
 * plain text naming the status it has now, else null.
 */
export function completeRefusalText(error: unknown): string | null {
  if (!(error instanceof ApiError) || error.status !== 409 || error.code !== 'INVALID_STATE_TRANSITION') return null;
  if (error.reasonCode === 'end_consultation') return 'This is an online visit. It is completed when the doctor ends the consultation, so nothing was changed here.';
  const current = error.errors.current_status?.[0];
  if (!current || !(current in APPOINTMENT_STATUS)) return null;
  return `This visit is now ${APPOINTMENT_STATUS[current as AppointmentStatus].label.toLowerCase()}.`;
}

/** A no-show the server cannot allow yet: nothing records who joined an online visit (409 `join_not_proven`). */
export function noShowRefusalText(error: unknown): string | null {
  return error instanceof ApiError && error.status === 409 && error.reasonCode === 'join_not_proven'
    ? 'A no-show cannot be recorded for an online visit yet, because MediConnect does not record who joined. Nothing was changed.'
    : null;
}

/** The reasons the clinic may give (docs/decisions/booking-fees-wording-4.md). A doctor who is also clinic staff is refused the third. */
export const STAFF_CANCEL_REASONS = {
  DOCTOR_UNAVAILABLE: 'The doctor is not available',
  CLINIC_CLOSED: 'The clinic is closed',
  PATIENT_REQUEST: 'The patient asked to cancel',
  OTHER: 'Other reason',
} as const;
export type StaffCancelReason = keyof typeof STAFF_CANCEL_REASONS;

/** The patient's own reasons, as the website words them: all the server takes where `cancels_as_patient` is true. */
export const PATIENT_CANCEL_REASONS = {
  SCHEDULE_CONFLICT: 'I have a schedule conflict',
  NO_LONGER_NEEDED: 'I no longer need it',
  BOOKED_BY_MISTAKE: 'I booked it by mistake',
  OTHER: 'Other reason',
} as const;
export type CancelReason = StaffCancelReason | keyof typeof PATIENT_CANCEL_REASONS;

/** A request that waits for the clinic is declined, not cancelled, so no cancel is offered beside it. */
export const offersCancel = (a: Pick<AppointmentDetail, 'allowed_actions' | 'status'> | null | undefined): boolean =>
  Boolean(a?.allowed_actions.includes('cancel') && a.status !== 'PENDING_CONFIRMATION');

/**
 * What the question says about money; null before a reason is chosen and on a visit nothing was to be paid online for (HMO, free,
 * paid at the clinic or its fee waived). No amount: the server shows none to a clinic.
 */
export function cancelMoneyText(
  a: Pick<AppointmentDetail, 'payer_type' | 'fee' | 'due_at_clinic' | 'paid_online' | 'reservation_fee_waived_by_clinic' | 'cancels_as_patient'>,
  reason: CancelReason | '',
): string | null {
  // Only a booking that pays the reservation fee or everything online carries `paid_online` beside `due_at_clinic`.
  const atClinic = a.due_at_clinic !== undefined && a.paid_online === undefined;
  if (!reason || a.payer_type === 'HMO' || a.fee.amount === 0 || a.reservation_fee_waived_by_clinic || atClinic) return null;
  return reason === 'PATIENT_REQUEST' || a.cancels_as_patient
    ? 'This counts as a cancel by the patient. The reservation fee may be kept under the terms the patient accepted.'
    : 'If the patient paid online, a refund request goes to MediConnect Finance.';
}

/** `retried`: an earlier try got no answer, so a refusal may be caused by that try. */
const unchanged = (retried: boolean) => (retried ? 'Your earlier request may be what changed it.' : 'Your request changed nothing.');

/** A definite "no" to a cancel, in plain words; null when the answer is not known or the same request can simply be sent again. */
export function cancelRefusal(error: unknown, retried: boolean): { tone: 'warning'; text: string; twoStep?: boolean } | null {
  if (!(error instanceof ApiError)) return null;
  const refusal = (why: string) => ({ tone: 'warning' as const, text: `${why} ${unchanged(retried)}` });
  if (error.code === 'MFA_REQUIRED') return { ...refusal('Set up two-step sign-in before you cancel a visit.'), twoStep: true };
  // The server gives no code that tells these apart.
  if (error.status === 403) return refusal('Your account cannot cancel this visit. Staff cannot cancel, as the clinic, their own visit, one they booked, or one for someone they act for.');
  if (error.status === 404) return refusal('This visit cannot be cancelled from your account.');
  if (error.status !== 409 || error.code !== 'INVALID_STATE_TRANSITION') return null;
  return refusal(error.reasonCode === 'patient_cancel_closed'
    ? 'This visit has already started, or the patient is checked in, so you cannot cancel it from your account.'
    : 'This visit can no longer be cancelled: it is already cancelled, or it has started.');
}

/** The statuses the server no longer lets anyone cancel. */
export const cannotCancel = (status: AppointmentStatus) => ['IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'NO_SHOW'].includes(status);

/** An action whose notice can name what the booking is, and the booking as the page had it when it was sent. */
export type ActionAfter =
  | { kind: 'approve' | 'waive' | 'propose' | 'withdraw'; before: AppointmentDetail }
  /** A cancel the server refused: only the status read afterwards says why. */
  | { kind: 'cancel'; before: AppointmentDetail; retried: boolean };

/** The notice once the booking has been read again (check-fees27 C-1): the usual sentence only if that read agrees with it. */
export function afterAction(after: ActionAfter, done: string, now: AppointmentDetail): { tone: 'success' | 'info' | 'warning'; text: string } {
  const { kind, before } = after;
  const label = APPOINTMENT_STATUS[now.status].label.toLowerCase();
  if (after.kind === 'cancel') {
    if (!cannotCancel(now.status)) return { tone: 'warning', text: done };
    const why = now.status === 'CANCELLED' ? 'This visit is already cancelled.'
      : now.status === 'IN_PROGRESS' ? 'This visit has already started, so it cannot be cancelled.'
        : `This visit is now ${label}, so it cannot be cancelled.`;
    return { tone: 'warning', text: `${why} ${unchanged(after.retried)}` };
  }
  const confirms = kind === 'approve' || kind === 'waive';
  if (confirms ? now.status !== 'CONFIRMED' : now.status !== before.status) {
    return { tone: 'info', text: `${done} ${kind === 'approve' ? 'It' : 'The booking'} is now ${label}.` };
  }
  if (!confirms && now.starts_at !== before.starts_at) return { tone: 'info', text: `${done} The booking has moved. See its time below.` };
  const rest = {
    approve: `It is now confirmed.${now.needs_rescheduling ? ' It still needs a new time.' : ''}`,
    waive: 'The visit is confirmed.',
    propose: 'The appointment has not moved; it moves only if the patient or guardian accepts.',
    withdraw: 'The appointment stays at its current time.',
  }[kind as Exclude<ActionAfter['kind'], 'cancel'>];
  return { tone: 'success', text: `${done} ${rest}` };
}
