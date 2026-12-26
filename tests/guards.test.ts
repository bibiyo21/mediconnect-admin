import { ApiError } from '@/lib/api';
import { attemptAfterFailure, type Attempt } from '@/lib/useGuardedWrite';
import { validatePeriod } from '@/lib/reports';
import { describe, expect, it } from 'vitest';

const attempt: Attempt = { kind: 'payout.approve', key: 'k1', body: { expected_status: 'PENDING' } };
const refusal = (status: number, code = 'X') => new ApiError(status, { message: 'm', code });

describe('attemptAfterFailure', () => {
  it('keeps an attempt that may have been applied (no answer, 5xx, in progress)', () => {
    expect(attemptAfterFailure(attempt, false, true, new Error('network'))).toBe(attempt);
    expect(attemptAfterFailure(attempt, true, true, refusal(503))).toBe(attempt);
    expect(attemptAfterFailure(attempt, true, true, refusal(409, 'IDEMPOTENCY_IN_PROGRESS'))).toBe(attempt);
  });

  it.each([401, 419, 429])('keeps the earlier in-doubt attempt when its retry is turned away with %i', (status) => {
    expect(attemptAfterFailure(attempt, true, true, refusal(status))).toBe(attempt);
  });

  it('keeps the earlier in-doubt attempt when its retry never left', () => {
    expect(attemptAfterFailure(attempt, true, false, new TypeError('Failed to fetch'))).toBe(attempt);
    expect(attemptAfterFailure(attempt, false, false, new TypeError('Failed to fetch'))).toBeNull();
  });

  it('does not hold a first try that was turned away before the server looked at it', () => {
    expect(attemptAfterFailure(attempt, false, true, refusal(429))).toBeNull();
  });

  it('drops the attempt after a definite refusal', () => {
    expect(attemptAfterFailure(attempt, true, true, refusal(409, 'payout_status_changed'))).toBeNull();
    expect(attemptAfterFailure(attempt, true, true, refusal(422))).toBeNull();
  });
});

describe('validatePeriod', () => {
  it('accepts real days, including 29 February in a leap year', () => {
    expect(validatePeriod({ from: '2028-02-29', to: '2028-03-01' })).toEqual({});
  });

  it.each([['2026-02-30', '2026-03-01'], ['2026-02-01', '2026-02-31'], ['2027-02-29', '2027-03-01'], ['2026-13-01', '2026-13-02'], ['2026-04-31', '2026-05-01']])('rejects the impossible date %s / %s', (from, to) => {
    expect(validatePeriod({ from, to }).form).toMatch(/not a real date/);
  });
});
