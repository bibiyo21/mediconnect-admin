import { ApiError } from '@/lib/api';
import { canComplete, completeRefusalText, noShowRefusalText } from '@/lib/appointments';
import { describe, expect, it } from 'vitest';
import { type Schema } from './contract';

const refusal = (status: number, code: string, errors: Record<string, string[]> = {}) => new ApiError(status, { message: 'm', code, errors });

describe('canComplete', () => {
  it('shows the action only when the API offers it', () => {
    expect(canComplete({ allowed_actions: ['check_in', 'no_show'] })).toBe(false);
    expect(canComplete({ allowed_actions: ['no_show', 'complete'] satisfies Schema<'AppointmentDetailResource'>['allowed_actions'] })).toBe(true);
    expect(canComplete({ allowed_actions: [] })).toBe(false);
    expect(canComplete(null)).toBe(false);
  });
});

describe('completeRefusalText', () => {
  it.each([
    ['not_completable', 'CONFIRMED', 'This visit is now confirmed.'],
    ['appointment_status_changed', 'COMPLETED', 'This visit is now completed.'],
    ['not_completable', 'NO_SHOW', 'This visit is now no-show.'],
  ])('names the status now (%s, %s)', (_reason, current, text) => {
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION', { current_status: [current] }))).toBe(text);
  });

  it('says an online visit is completed by ending the consultation', () => {
    const error = new ApiError(409, { message: 'm', code: 'INVALID_STATE_TRANSITION', errors: { current_status: ['IN_PROGRESS'] }, reason_code: 'end_consultation' });
    expect(completeRefusalText(error)).toContain('when the doctor ends the consultation');
  });

  it('returns null for anything else', () => {
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION'))).toBeNull();
    expect(completeRefusalText(refusal(409, 'INVALID_STATE_TRANSITION', { current_status: ['SOMETHING'] }))).toBeNull();
    expect(completeRefusalText(refusal(409, 'CONCURRENT_MODIFICATION', { current_status: ['CONFIRMED'] }))).toBeNull();
    expect(completeRefusalText(refusal(403, 'FORBIDDEN'))).toBeNull();
    expect(completeRefusalText(refusal(422, 'VALIDATION_FAILED', { expected_status: ['bad'] }))).toBeNull();
    expect(completeRefusalText(new Error('network'))).toBeNull();
  });
});

describe('a no-show for an online visit', () => {
  it('join_not_proven gets plain words; other refusals do not', () => {
    expect(noShowRefusalText(new ApiError(409, { message: 'm', code: 'INVALID_STATE_TRANSITION', reason_code: 'join_not_proven' }))).toContain('online visit');
    expect(noShowRefusalText(refusal(409, 'INVALID_STATE_TRANSITION'))).toBeNull();
  });
});
