import { ApiError } from '@/lib/api';
import { coverageBody, hmoMessage, orNull, type CoverageCheck } from '@/lib/hmos';
import { describe, expect, it } from 'vitest';

const visit = { appointment: { id: 'a1', reference_code: 'MC-1', starts_at: '2027-01-12T02:00:00Z' }, walk_in: null } as unknown as CoverageCheck;
const walkIn = { appointment: null, walk_in: { entry_id: 'e1', queue_number: 4 } } as unknown as CoverageCheck;

describe('coverageBody', () => {
  it('names the visit time it answers, and keeps the LOA only with a confirmation', () => {
    expect(coverageBody(visit, 'VERIFIED', ' LOA-1 ', ' ')).toEqual({ status: 'VERIFIED', expected_starts_at: '2027-01-12T02:00:00Z', loa_reference: 'LOA-1', notes: null });
    expect(coverageBody(visit, 'REJECTED', 'LOA-1', 'called')).toEqual({ status: 'REJECTED', expected_starts_at: '2027-01-12T02:00:00Z', loa_reference: null, notes: 'called' });
  });

  it('sends no time for a walk-in', () => {
    expect(coverageBody(walkIn, 'UNAVAILABLE', '', '')).not.toHaveProperty('expected_starts_at');
  });
});

describe('hmoMessage', () => {
  it('keeps the conflict-of-interest wording and hides other refusals of permission', () => {
    expect(hmoMessage(new ApiError(403, { message: 'Somebody else must confirm your own coverage.', code: 'FORBIDDEN' }))).toBe('Somebody else must confirm your own coverage.');
    expect(hmoMessage(new ApiError(403, { message: 'This action is unauthorized.', code: 'FORBIDDEN' }))).toBe('You do not have permission to do this.');
  });

  it('shows why a moved visit was refused', () => {
    expect(hmoMessage(new ApiError(409, { message: 'This visit was moved.', code: 'INVALID_STATE_TRANSITION' }))).toBe('This visit was moved.');
  });
});

describe('orNull', () => {
  it('turns blank into null', () => {
    expect(orNull('   ')).toBeNull();
    expect(orNull(' x ')).toBe('x');
  });
});
