import { ApiError } from '@mediconnect/api-client';
import { describe, expect, it } from 'vitest';
import { answerRefusal, countText, timeLeft, waitingRows } from '@/lib/approvals';

/** Clinic approval: which bookings wait, the time left and what a refusal says. Synthetic data only. */
const NOW = Date.parse('2027-01-10T00:00:00Z');
const row = (id: string, confirm_by: string | undefined, status = 'PENDING_CONFIRMATION') => ({ id, status, confirm_by }) as never;
const refused = (status: number, code: string, reason?: string, current?: string) =>
  new ApiError(status, { message: 'x', code, reason_code: reason, errors: current ? { current_status: [current] } : {} } as never);
const context = { kind: 'approve' as const, startsAt: '2027-01-11T01:00:00Z', now: NOW, retried: false };

describe('what waits', () => {
  it('keeps only bookings that can still be answered, the nearest deadline first', () => {
    const rows = [row('late', '2027-01-12T00:00:00Z'), row('gone', '2027-01-09T23:59:59Z'), row('old-hmo', undefined), row('done', '2027-01-12T00:00:00Z', 'CONFIRMED'), row('soon', '2027-01-10T00:30:00Z')];
    expect((waitingRows(rows, NOW) as { id: string }[]).map((a) => a.id)).toEqual(['soon', 'late']);
  });

  it('says a page that was not the last is at least that many', () => {
    expect(countText(2, false)).toBe('2');
    expect(countText(20, true)).toBe('20+');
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
