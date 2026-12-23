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
