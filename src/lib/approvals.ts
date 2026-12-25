/**
 * Clinic approval (booking fees increment 6): which bookings wait for an answer, the time left and the words for a refusal. The server
 * decides who may answer and judges every answer; this only reads and words what it says.
 */
import { ApiError } from '@mediconnect/api-client';
import type { components } from '@mediconnect/api-client';
import { APPOINTMENT_STATUS, type AppointmentStatus } from './appointments';

/** GET /appointments/awaiting-answer: `appointments` are the first 20 by deadline, left out when only the numbers were asked for. */
export type AwaitingAnswer = components['schemas']['AwaitingAnswerResource'];

/** The server's count stops here, so this many means this many or more. */
const COUNT_LIMIT = 100;

/**
 * An answer as it stands at `now`: the server leaves out what can no longer be answered, and time has moved on since. With rows, those
 * past their deadline go (the order stays the server's); with numbers alone, a nearest deadline that has passed is at least one fewer.
 */
export function waitingNow(answer: AwaitingAnswer, now: number) {
  const { appointments, count, nearest_confirm_by: nearest } = answer;
  const rows = appointments ? appointments.filter((a) => a.confirm_by !== undefined && Date.parse(a.confirm_by) > now) : null;
  const passed = appointments && rows ? appointments.length - rows.length : nearest && Date.parse(nearest) <= now ? 1 : 0;
  return {
    count: Math.max(count - passed, 0),
    atLeast: count >= COUNT_LIMIT,
    rows,
    /** There are bookings beyond the ones sent. */
    more: count > (appointments?.length ?? count),
  };
}

export const countText = (count: number, atLeast: boolean) => `${count}${atLeast ? '+' : ''}`;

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
