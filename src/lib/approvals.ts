/**
 * Clinic approval (booking fees increment 6): which bookings wait for an answer, the time left and the words for a refusal. The server
 * decides who may answer and judges every answer; this only reads and words what it says.
 */
import { ApiError } from '@mediconnect/api-client';
import { APPOINTMENT_STATUS, type Appointment, type AppointmentStatus } from './appointments';

/** Bookings that can still be answered, the nearest deadline first. An old HMO row waits with no `confirm_by` and cannot be answered. */
export const waitingRows = <T extends Pick<Appointment, 'status' | 'confirm_by'>>(rows: T[], now: number): T[] =>
  rows.filter((a) => a.status === 'PENDING_CONFIRMATION' && a.confirm_by !== undefined && Date.parse(a.confirm_by) > now)
    .sort((a, b) => Date.parse(a.confirm_by!) - Date.parse(b.confirm_by!));

/** The list has pages and no total, so a count with more pages behind it is a minimum. */
export const countText = (count: number, more: boolean) => `${count}${more ? '+' : ''}`;

const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "1 day 3 hours", rounded down so it never promises more time than there is; null once the moment has passed. */
export function timeLeft(iso: string, now: number): string | null {
  const minutes = Math.floor((Date.parse(iso) - now) / 60_000);
  if (!(Date.parse(iso) > now)) return null;
  if (minutes < 1) return 'less than a minute';
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const parts = days > 0 ? [unit(days, 'day'), hours && unit(hours, 'hour')] : [hours && unit(hours, 'hour'), rest && unit(rest, 'minute')];
  return parts.filter(Boolean).join(' ');
}

export const EXPIRED_TEXT = 'Too late: nobody answered in time, so this booking expired and the time was released.';

export interface Refusal {
  tone: 'info' | 'warning';
  text: string;
  /** The person has to set up two-step sign-in first. */
  twoStep?: boolean;
}

/**
 * A definite "no" to an approve or decline, in plain words; null when the answer is not known or the same request can simply be sent
 * again. `retried`: an earlier try got no answer, so a refusal may be caused by that try.
 */
export function answerRefusal(error: unknown, { startsAt, now, retried }: { startsAt: string; now: number; retried: boolean }): Refusal | null {
  if (!(error instanceof ApiError)) return null;
  const after = retried ? 'Your earlier request may be what changed it.' : 'Your request changed nothing.';
  const refusal = (tone: Refusal['tone'], why: string): Refusal => ({ tone, text: `${why} ${after}` });
  // Too late: time ran out, so an earlier try changed nothing and is not blamed.
  const tooLate = (why: string): Refusal => ({ tone: 'warning', text: retried ? why : `${why} ${after}` });
  if (error.code === 'MFA_REQUIRED') return { ...refusal('warning', 'Set up two-step sign-in before you answer bookings.'), twoStep: true };
  if (error.status === 403) return refusal('warning', 'You can no longer answer this booking. Your access has changed.');
  if (error.status === 404) return refusal('warning', 'This booking is no longer available to you.');
  if (error.status !== 409 || error.code !== 'INVALID_STATE_TRANSITION') return null;
  if (error.reasonCode === 'approval_deadline_passed') {
    return tooLate(now >= Date.parse(startsAt)
      ? 'Too late: the visit time has already started, so this booking can no longer be answered.'
      : 'Too late: the time to answer has passed, so the booking expires and the time is released.');
  }
  const current = error.errors.current_status?.[0];
  if (error.reasonCode === 'not_waiting_approval' && current === 'EXPIRED') return tooLate(EXPIRED_TEXT);
  if (error.reasonCode === 'not_waiting_approval' && current && current in APPOINTMENT_STATUS) {
    // Someone else was quicker: nothing is wrong.
    return refusal('info', `This booking had already been answered or cancelled: it is now ${APPOINTMENT_STATUS[current as AppointmentStatus].label.toLowerCase()}.`);
  }
  return refusal('warning', 'This booking can no longer be answered.');
}
