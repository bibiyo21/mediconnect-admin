import { ApiError } from '@/lib/api';
import { acceptanceBody, EMPTY_ACCEPTANCE, changedFields, coverageBody, hmoMessage, mergeSummary, isRefusal, orNull, pickerOptions, rowErrors, type CoverageCheck } from '@/lib/hmos';
import { describe, expect, it } from 'vitest';
import { type Part } from './contract';

const visit = { appointment: { id: 'a1', reference_code: 'MC-1', starts_at: '2027-01-12T02:00:00Z' }, walk_in: null } satisfies Part<CoverageCheck> as CoverageCheck;
const walkIn = { appointment: null, walk_in: { entry_id: 'e1', queue_number: 4 } } satisfies Part<CoverageCheck> as CoverageCheck;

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

  it.each(['accreditation_exists', 'open_accreditation_limit', 'daily_accreditation_limit'])('has its own words for %s', (reason_code) => {
    const error = new ApiError(409, { message: 'server words', code: 'INVALID_STATE_TRANSITION', reason_code });
    expect(hmoMessage(error)).not.toBe('server words');
    expect(hmoMessage(error)).toMatch(/accreditation/);
  });

  it('shows why a moved visit was refused', () => {
    expect(hmoMessage(new ApiError(409, { message: 'This visit was moved.', code: 'INVALID_STATE_TRANSITION' }))).toBe('This visit was moved.');
  });
});

describe('mergeSummary', () => {
  it('names what was skipped and replaced, and stays quiet about zero and moved rows', () => {
    expect(mergeSummary({ hmo_plans: 3, skipped_hmo_memberships: 2, skipped_hmo_doctor_acceptance: 0, replaced_hmo_clinic_accreditations: 1 }))
      .toBe('The organizations were merged. Not moved, because the destination already has one for the same card, or the same place and start date: 2 patient cards. Ended at the destination and replaced by the other organization\'s record: 1 clinic accreditation.');
    expect(mergeSummary({ hmo_plans: 3 })).toBe('The organizations were merged.');
  });

  it('reports ended rows and kept approval rules, and counts a longer waiting request once (gate m-2)', () => {
    expect(mergeSummary({ ended_hmo_clinic_accreditations: 1, ended_hmo_doctor_acceptance: 2, ended_hmo_memberships: 0 }))
      .toBe('The organizations were merged. Ended, because the destination already has a request or approval for the same place and start date: 1 clinic accreditation, 2 doctor acceptances.');
    expect(mergeSummary({ replaced_hmo_clinic_accreditations: 1, replaced_longer_waiting_requests: 1 }))
      .toBe('The organizations were merged. Ended at the destination and replaced by the other organization\'s record: 1 clinic accreditation. Waiting requests that asked for a longer period than the verified one that replaced them: 1. Ask for them to be submitted again if still wanted.');
    expect(mergeSummary({ loa_required_kept_hmo_doctor_acceptance: 1 }))
      .toBe('The organizations were merged. Now also needs an approval (LOA), because the matching record did: 1 doctor acceptance.');
  });

  it('says a replacement needs review only when the server counted one that is still waiting', () => {
    expect(mergeSummary({ replaced_hmo_clinic_accreditations: 2, replaced_by_waiting_request: 1 }))
      .toBe('The organizations were merged. Ended at the destination and replaced by the other organization\'s record: 2 clinic accreditations. Replacements that are still waiting requests: 1. They need review; those are not verified until then.');
    expect(mergeSummary({ replaced_hmo_clinic_accreditations: 2, replaced_by_waiting_request: 0 })).not.toContain('review');
  });

  it('says a waiting request that replaced a lapsed row still needs review (review-7c2 m-3)', () => {
    expect(mergeSummary({ lapsed_replaced_by_waiting_request: 1 }))
      .toBe('The organizations were merged. Lapsed approvals at the destination replaced by a waiting request: 1. That request still needs review; it is not verified until then.');
    expect(mergeSummary({ lapsed_replaced_by_waiting_request: 0 })).toBe('The organizations were merged.');
  });

  it('says what is not verified once when both kinds of replacement happened (review-6w6 n-6)', () => {
    expect(mergeSummary({ replaced_hmo_clinic_accreditations: 1, replaced_by_waiting_request: 1, lapsed_replaced_by_waiting_request: 1 }).match(/not verified until then/g)).toHaveLength(1);
  });

  it('gives the name left out its own reason: a third organization uses it', () => {
    expect(mergeSummary({ skipped_source_name_alias: 1 }))
      .toBe('The organizations were merged. The old name was not kept, because another organization uses it. Check that organization.');
    expect(mergeSummary({ skipped_source_name_alias: 0 })).toBe('The organizations were merged.');
  });
});

describe('orNull', () => {
  it('turns blank into null', () => {
    expect(orNull('   ')).toBeNull();
    expect(orNull(' x ')).toBe('x');
  });
});

describe('pickerOptions (M-1: a merge must go where the screen says)', () => {
  const alpha = { id: 'a', name: 'Alpha Health' };
  const beta = { id: 'b', name: 'Beta Health' };

  it('keeps the chosen organization when a new search no longer finds it', () => {
    expect(pickerOptions([beta], [], alpha, 'a')).toEqual([alpha, beta]);
  });

  it('keeps the register flag on a suggested organization', () => {
    const flagged = { ...alpha, regulator_not_listed: true };
    expect(pickerOptions([flagged], [alpha], null, '')).toEqual([flagged]);
  });

  it('adds nothing twice, drops it once the value is cleared, and never offers the excluded one', () => {
    expect(pickerOptions([alpha], [], alpha, 'a')).toEqual([alpha]);
    expect(pickerOptions([beta], [], alpha, '')).toEqual([beta]);
    expect(pickerOptions([beta], [], alpha, 'a', 'a')).toEqual([beta]);
  });
});

describe('isRefusal (M-2: still in progress is not "not changed")', () => {
  const answer = (status: number, code: string) => new ApiError(status, { message: 'x', code });

  it('is false while the first request is still running or the answer is lost', () => {
    expect(isRefusal(answer(409, 'IDEMPOTENCY_IN_PROGRESS'))).toBe(false);
    expect(isRefusal(answer(500, 'SERVER_ERROR'))).toBe(false);
    expect(isRefusal(new TypeError('offline'))).toBe(false);
  });

  it('is true for a changed or missing record', () => {
    expect(isRefusal(answer(409, 'INVALID_STATE_TRANSITION'))).toBe(true);
    expect(isRefusal(answer(404, 'NOT_FOUND'))).toBe(true);
  });

  it('shows the sentence of a 409, not its field value', () => {
    expect(hmoMessage(new ApiError(409, { message: 'Already decided.', code: 'CONFLICT', errors: { current_status: ['APPROVED_NEW'] } }))).toBe('Already decided.');
  });
});

describe('changedFields (M-3: a save never puts back an old verification)', () => {
  it('sends only what was edited', () => {
    expect(changedFields({ copay_rule: null, verification_status: 'VERIFIED' }, { copay_rule: '10%', verification_status: 'VERIFIED' })).toEqual({ copay_rule: '10%' });
  });
});

describe('rowErrors', () => {
  it('blocks approval for every code except the merge note', () => {
    expect(rowErrors({ validation_errors: [] })).toEqual({ messages: [], blocked: false });
    expect(rowErrors({ validation_errors: ['matched_through_merge'] }).blocked).toBe(false);
    expect(rowErrors({ validation_errors: ['matched_through_merge', 'duplicate_in_file'] }).blocked).toBe(true);
  });
});

describe('register import refusals', () => {
  it('reads the row again when an approval was sent without the organization version', () => {
    const error = new ApiError(422, { message: 'x', code: 'VALIDATION_FAILED', errors: { organization_version: ['Send the version.'] } });
    expect(isRefusal(error)).toBe(true);
    expect(hmoMessage(error)).toBe('This row was out of date. Check what the directory holds now, then decide again.');
    expect(isRefusal(new ApiError(422, { message: 'x', code: 'VALIDATION_FAILED', errors: { reason: ['Required.'] } }))).toBe(false);
  });

  it('blocks approval of a rejected organization', () => {
    expect(rowErrors({ validation_errors: ['organization_rejected'] }).blocked).toBe(true);
  });
});

describe('acceptanceBody', () => {
  it('submits an in-person row for the location, with empty optional fields as null', () => {
    expect(acceptanceBody({ ...EMPTY_ACCEPTANCE, hmo_id: 'h', from: '2027-01-01' }, 'l')).toEqual({
      hmo_id: 'h', hmo_plan_id: null, consultation_type: 'IN_PERSON', clinic_location_id: 'l', effective_from: '2027-01-01', effective_until: null, loa_required: null,
    });
    expect(acceptanceBody({ ...EMPTY_ACCEPTANCE, hmo_id: 'h', from: '2027-01-01', loa: 'no' }, 'l').loa_required).toBe(false);
  });
});
