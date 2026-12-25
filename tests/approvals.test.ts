import { ApiError } from '@mediconnect/api-client';
import { describe, expect, it } from 'vitest';
import { answerRefusal, countText, timeLeft, waitingNow, type AwaitingAnswer } from '@/lib/approvals';
import { type Part } from './contract';

/** Clinic approval: which bookings wait, the time left and what a refusal says. Synthetic data only. */
const NOW = Date.parse('2027-01-10T00:00:00Z');
const refused = (status: number, code: string, reason?: string, current?: string) =>
  new ApiError(status, { message: 'x', code, reason_code: reason, errors: current ? { current_status: [current] } : {} });
const context = { startsAt: '2027-01-11T01:00:00Z', now: NOW, retried: false };

/** An answer of GET /appointments/awaiting-answer, with rows when `deadlines` are given. */
const found = (count: number, nearest: string | null, deadlines?: string[]) =>
  ({ count, nearest_confirm_by: nearest, ...(deadlines ? { appointments: deadlines.map((confirm_by, i) => ({ id: String(i), confirm_by })) } : {}) } satisfies Part<AwaitingAnswer>) as AwaitingAnswer;
const LATER = '2027-01-12T00:00:00Z';
const PASSED = '2027-01-09T23:59:59Z';

describe('what waits', () => {
  it.each([0, 1, 20, 21, 100])('takes the server’s count of %i, and 100 as 100 or more', (count) => {
    const rows = Array.from({ length: Math.min(count, 20) }, () => LATER);
    for (const answer of [found(count, count ? LATER : null), found(count, count ? LATER : null, rows)]) {
      const now = waitingNow(answer, NOW);
      expect(countText(now.count, now.atLeast)).toBe(count === 100 ? '100+' : String(count));
    }
    expect(waitingNow(found(count, count ? LATER : null, rows), NOW).more).toBe(count > 20);
  });

  it('keeps the server’s order and leaves out a row whose deadline has passed since', () => {
    const now = waitingNow(found(3, PASSED, ['2027-01-13T00:00:00Z', PASSED, LATER]), NOW);
    expect(now.rows?.map((a) => a.id)).toEqual(['0', '2']);
    expect(now).toMatchObject({ count: 2, more: false });
  });

  it('with numbers alone takes one off once the nearest deadline has passed, and never below none', () => {
    expect(waitingNow(found(3, PASSED), NOW)).toMatchObject({ count: 2, rows: null });
    expect(waitingNow(found(1, '2027-01-10T00:00:00Z'), NOW).count).toBe(0);
    expect(waitingNow(found(0, null), NOW).count).toBe(0);
    // 100 means 100 or more, so one fewer is only known to be at least 99.
    expect(countText(waitingNow(found(100, PASSED), NOW).count, true)).toBe('99+');
  });
});

describe('time left', () => {
  it.each([
    ['2027-01-10T00:00:30Z', 'less than a minute'],
    ['2027-01-10T00:01:00Z', '1 minute'],
    ['2027-01-10T00:59:59Z', '59 minutes'],
    ['2027-01-10T05:20:00Z', '5 hours 20 minutes'],
    ['2027-01-10T01:00:00Z', '1 hour'],
    ['2027-01-11T03:10:00Z', '1 day 3 hours'],
  ])('%s is %s', (iso, text) => {
    expect(timeLeft(iso, NOW)).toBe(text);
  });
  it('is nothing once the moment has passed', () => {
    expect(timeLeft('2027-01-10T00:00:00Z', NOW)).toBeNull();
  });
});

describe('refusals', () => {
  it('words an answer given by someone else calmly, with what the booking is now', () => {
    expect(answerRefusal(refused(409, 'INVALID_STATE_TRANSITION', 'not_waiting_approval', 'CONFIRMED'), context)).toEqual({
      tone: 'info', text: 'This booking had already been answered or cancelled: it is now confirmed. Your request changed nothing.',
    });
    expect(answerRefusal(refused(409, 'INVALID_STATE_TRANSITION', 'not_waiting_approval', 'CANCELLED'), { ...context, retried: true })?.text)
      .toBe('This booking had already been answered or cancelled: it is now cancelled. Your earlier request may be what changed it.');
  });

  it('tells too late from a visit that already started', () => {
    const error = refused(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed');
    expect(answerRefusal(error, context)?.text).toContain('the time to answer has passed');
    expect(answerRefusal(error, { ...context, now: Date.parse(context.startsAt) })?.text).toContain('the visit time has already started');
  });

  it('says an expired booking expired, not that somebody answered it', () => {
    const error = refused(409, 'INVALID_STATE_TRANSITION', 'not_waiting_approval', 'EXPIRED');
    const expired = 'Too late: nobody answered in time, so this booking expired and the time was released.';
    expect(answerRefusal(error, context)).toEqual({ tone: 'warning', text: `${expired} Your request changed nothing.` });
    expect(answerRefusal(error, { ...context, retried: true })?.text).toBe(expired);
  });

  it('does not say an earlier try changed a booking that was too late to answer', () => {
    const error = refused(409, 'INVALID_STATE_TRANSITION', 'approval_deadline_passed');
    expect(answerRefusal(error, { ...context, retried: true })?.text).toBe('Too late: the time to answer has passed, so the booking expires and the time is released.');
  });

  it('does not blame the doctor’s place when access is refused, which stops clinic staff too', () => {
    expect(answerRefusal(refused(403, 'FORBIDDEN'), context)?.text).toBe('You can no longer answer this booking. Your access has changed. Your request changed nothing.');
  });

  it('explains no longer allowed, gone and two-step sign-in', () => {
    expect(answerRefusal(refused(403, 'FORBIDDEN'), context)?.text).toContain('You can no longer answer this booking');
    expect(answerRefusal(refused(404, 'NOT_FOUND'), context)?.text).toContain('no longer available to you');
    expect(answerRefusal(refused(401, 'MFA_REQUIRED'), context)).toMatchObject({ twoStep: true });
  });

  it('leaves everything else to the dialog', () => {
    for (const error of [refused(500, 'SERVER_ERROR'), refused(409, 'CONCURRENT_MODIFICATION'), refused(429, 'RATE_LIMITED'), new TypeError('offline')]) {
      expect(answerRefusal(error, context)).toBeNull();
    }
  });
});
