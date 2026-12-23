import type { components } from '@mediconnect/api-client';
import { ApiError, userMessage } from './api';
import { outcomeUnknown } from './refunds';

type S = components['schemas'];
export type Hmo = S['AdminHmoResource'];
export type Plan = S['HmoPlanResource'];
export type Submission = S['AdminHmoSubmissionResource'];
export type Duplicate = S['HmoDuplicateResource'];
export type Accreditation = S['AccreditationResource'];
export type Acceptance = S['AcceptanceResource'];
export type CoverageCheck = S['CoverageCheckResource'];
export type ImportRecord = S['HmoImportRecordResource'];
/** The contract types `counts` loosely; this is what the server sends. */
export type ImportBatch = Omit<S['HmoImportBatchResource'], 'counts'> & { counts: Record<'new' | 'changed' | 'unchanged' | 'removed' | 'invalid', number> };
export type OrganizationForm = Omit<S['CreateHmoRequest'], 'verify'>;

export type Ref = { id: string; name: string; regulator_not_listed?: boolean };

/** Shown to staff wherever a flagged HMO is chosen or reviewed: the server refuses new bookings with it (HAG-95). */
export const NOT_ON_REGISTER = 'The official regulator does not list this HMO. Patients cannot book with it, even after it is verified.';
export type Candidate = { hmo_id: string; name: string; band: string; score: number };
export type Tone = 'neutral' | 'success' | 'warning' | 'error' | 'info';

export const ORGANIZATION_TYPES = { HMO: 'HMO', INSURER: 'Insurer', TPA: 'Third-party administrator', OTHER: 'Other' };
export const REGULATORY = {
  UNKNOWN: 'Not known',
  WITH_CERTIFICATE_OF_AUTHORITY: 'Has a certificate of authority',
  NOT_LISTED: 'Not listed by the regulator',
};

export const VERIFICATION: Record<string, { label: string; tone: Tone }> = {
  SELF_REPORTED: { label: 'Self-reported', tone: 'warning' },
  UNVERIFIED: { label: 'Not verified', tone: 'neutral' },
  PENDING: { label: 'Waiting for review', tone: 'warning' },
  VERIFIED: { label: 'Verified', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'error' },
  EXPIRED: { label: 'Ended', tone: 'neutral' },
};

export const COVERAGE: Record<string, { label: string; tone: Tone }> = {
  NOT_CHECKED: { label: 'Not checked', tone: 'neutral' },
  PENDING: { label: 'Waiting for your answer', tone: 'warning' },
  VERIFIED: { label: 'Coverage confirmed', tone: 'success' },
  REJECTED: { label: 'Not covered', tone: 'error' },
  UNAVAILABLE: { label: 'HMO not reached', tone: 'info' },
  EXPIRED: { label: 'Closed without an answer', tone: 'neutral' },
};

export const SUBMISSION_STATUS: Record<string, string> = {
  PENDING_REVIEW: 'Waiting for review',
  NEEDS_INFO: 'Needs more information',
  APPROVED_NEW: 'Added as new organization',
  RESOLVED_TO_EXISTING: 'Matched to an organization',
  REJECTED: 'Rejected',
};

/** The register row now names an organization, and the decision was sent without its version (422). */
const versionRequired = (error: unknown) => error instanceof ApiError && error.status === 422 && Boolean(error.errors.organization_version);

/** Refusals that need a next step, keyed by the API's `reason_code`. */
const REFUSALS: Record<string, string> = {
  accreditation_exists: 'This accreditation is already on record or waiting for review. Check the list for this location instead of submitting it again.',
  open_accreditation_limit: 'This location has the most HMO accreditations that can wait for review. Add another after some have been decided.',
  daily_accreditation_limit: 'This location reached the daily limit for adding HMO accreditations. Try again tomorrow.',
};

const MERGE_ROWS: Record<string, [string, string]> = {
  hmo_clinic_accreditations: ['clinic accreditation', 'clinic accreditations'],
  hmo_doctor_acceptance: ['doctor acceptance', 'doctor acceptances'],
  hmo_memberships: ['patient card', 'patient cards'],
};

/** What a merge did not simply move: the `skipped_*`, `replaced_*`, `ended_*` and `loa_required_kept_*` counts. */
export function mergeSummary(counts: Record<string, number>): string {
  const list = (prefix: string, from = counts) => Object.entries(from)
    .filter(([key, n]) => key.startsWith(prefix) && n > 0)
    .map(([key, n]) => `${n} ${MERGE_ROWS[key.slice(prefix.length)]?.[n === 1 ? 0 : 1] ?? key.slice(prefix.length).replaceAll('_', ' ')}`)
    .join(', ');
  // A third organization holds the name, so it is not the destination that "already has" it.
  // `replaced_longer_waiting_requests` describes rows already counted elsewhere, so it gets its own sentence.
  const { skipped_source_name_alias: nameLeftOut = 0, replaced_longer_waiting_requests: longer = 0, lapsed_replaced_by_waiting_request: unverified = 0, replaced_by_waiting_request: waiting = 0, ...rows } = counts;
  const skipped = list('skipped_', rows);
  const replaced = list('replaced_', rows);
  const ended = list('ended_', rows);
  const approval = list('loa_required_kept_', rows);
  return [
    'The organizations were merged.',
    skipped ? `Not moved, because the destination already has one for the same card, or the same place and start date: ${skipped}.` : '',
    nameLeftOut > 0 ? 'The old name was not kept, because another organization uses it. Check that organization.' : '',
    replaced ? `Ended at the destination and replaced by the other organization's record: ${replaced}.` : '',
    // `replaced_by_waiting_request` is the part of those counts whose replacement has not been reviewed yet.
    waiting > 0 ? `Replacements that are still waiting requests: ${waiting}. They need review${unverified > 0 ? '' : '; those are not verified until then'}.` : '',
    unverified > 0 ? `Lapsed approvals at the destination replaced by a waiting request: ${unverified}. That request still needs review; ${waiting > 0 ? 'those are' : 'it is'} not verified until then.` : '',
    longer > 0 ? `Waiting requests that asked for a longer period than the verified one that replaced them: ${longer}. Ask for them to be submitted again if still wanted.` : '',
    ended ? `Ended, because the destination already has a request or approval for the same place and start date: ${ended}.` : '',
    approval ? `Now also needs an approval (LOA), because the matching record did: ${approval}.` : '',
  ].filter(Boolean).join(' ');
}

/** The API's own words for a refusal about a conflict of interest; otherwise the usual safe message. */
export function hmoMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403 && error.message.startsWith('Somebody else')) return error.message;
  if (error instanceof ApiError && error.reasonCode && Object.hasOwn(REFUSALS, error.reasonCode)) return REFUSALS[error.reasonCode];
  // A 409 can carry the current status as a field error; the message is the sentence meant for people.
  if (error instanceof ApiError && error.status === 409) return error.message;
  if (versionRequired(error)) return 'This row was out of date. Check what the directory holds now, then decide again.';
  return userMessage(error);
}

/** The server said the record is gone or changed. "Still in progress" is also a 409, but the outcome is not known yet. */
export function isRefusal(error: unknown): boolean {
  return versionRequired(error) || (error instanceof ApiError && (error.status === 404 || error.status === 409) && !outcomeUnknown(error));
}

/** The chosen organization stays among the options when a new search no longer finds it, so the select shows what will be sent. */
export function pickerOptions(found: Ref[], suggestions: Ref[], chosen: Ref | null, chosenId: string, exclude?: string): Ref[] {
  // A suggestion carries no register flag, so the found record stands in for it.
  const options = [...suggestions.map((s) => found.find((h) => h.id === s.id) ?? s), ...found.filter((h) => !suggestions.some((s) => s.id === h.id))];
  if (chosen && chosen.id === chosenId && !options.some((h) => h.id === chosenId)) options.unshift(chosen);
  return options.filter((h) => h.id !== exclude);
}

/** Only the fields that differ from what the form opened with, so a save never puts back what someone else changed since. */
export function changedFields<T extends object>(opened: T, now: T): Partial<T> {
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== opened[key as keyof T])) as Partial<T>;
}

/** Empty form fields are sent as null, never as ''. */
export const orNull = (value: string): string | null => value.trim() || null;

export const EMPTY_ACCEPTANCE = { hmo_id: '', plan: '', loa: '', from: '', until: '' };

/** A clinic submits in-person acceptance only; online acceptance is the doctor's to add. */
export function acceptanceBody(f: typeof EMPTY_ACCEPTANCE, locationId: string): S['StoreAcceptanceRequest'] {
  return {
    hmo_id: f.hmo_id,
    hmo_plan_id: f.plan || null,
    consultation_type: 'IN_PERSON',
    clinic_location_id: locationId,
    effective_from: f.from,
    effective_until: orNull(f.until),
    loa_required: f.loa ? f.loa === 'yes' : null,
  };
}

/** The body of a coverage answer. An appointment answer names the time shown, so the server can refuse it when the visit moved (409 visit_moved). */
export function coverageBody(check: CoverageCheck, answer: S['DecideCoverageCheckRequest']['status'], loa: string, notes: string): S['DecideCoverageCheckRequest'] {
  return {
    status: answer,
    ...(check.appointment ? { expected_starts_at: check.appointment.starts_at } : {}),
    loa_reference: answer === 'VERIFIED' ? orNull(loa) : null,
    notes: orNull(notes),
  };
}

export const IMPORT_STATUS: Record<string, { label: string; tone: Tone }> = {
  IN_REVIEW: { label: 'Waiting for review', tone: 'warning' },
  APPLIED: { label: 'Applied', tone: 'success' },
  ABANDONED: { label: 'Abandoned', tone: 'neutral' },
};

export const DIFF: Record<string, { label: string; tone: Tone }> = {
  NEW: { label: 'New', tone: 'info' },
  CHANGED: { label: 'Changed', tone: 'warning' },
  UNCHANGED: { label: 'Unchanged', tone: 'neutral' },
  REMOVED: { label: 'Removed from the register', tone: 'error' },
};

export const DECISION: Record<string, { label: string; tone: Tone }> = {
  PENDING: { label: 'Not decided', tone: 'neutral' },
  APPROVE: { label: 'Approved', tone: 'success' },
  REJECT: { label: 'Rejected', tone: 'error' },
  DEFER: { label: 'Deferred', tone: 'warning' },
};

const ROW_ERRORS: Record<string, string> = {
  invalid_name: 'The name is missing, cannot be read or is too long.',
  license_too_long: 'The licence number is too long.',
  ambiguous_match: 'More than one organization matches this row.',
  duplicate_in_file: 'Another row in the file points to the same organization, legal name or licence number.',
  organization_rejected: 'This organization is rejected in the directory, and an import cannot verify it again. Reject or defer this row. To bring it back, change it in the directory, then abandon this import and upload the file again.',
  matched_through_merge: 'This matched an organization that was merged away. It points to the one it became and changes nothing.',
};

/** What is wrong with a staged row. `blocked` rows cannot be approved; the merge note alone does not block. */
export function rowErrors(record: Pick<ImportRecord, 'validation_errors'>): { messages: string[]; blocked: boolean } {
  const codes = Array.isArray(record.validation_errors) ? (record.validation_errors as string[]) : [];
  return { messages: codes.map((c) => ROW_ERRORS[c] ?? 'This row has a problem.'), blocked: codes.some((c) => c !== 'matched_through_merge') };
}
