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
export type OrganizationForm = Omit<S['CreateHmoRequest'], 'verify'>;

export type Ref = { id: string; name: string };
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

/** The API's own words for a refusal about a conflict of interest; otherwise the usual safe message. */
export function hmoMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 403 && error.message.startsWith('Somebody else')) return error.message;
  // A 409 can carry the current status as a field error; the message is the sentence meant for people.
  if (error instanceof ApiError && error.status === 409) return error.message;
  return userMessage(error);
}

/** The server said the record is gone or changed. "Still in progress" is also a 409, but the outcome is not known yet. */
export function isRefusal(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 409) && !outcomeUnknown(error);
}

/** The chosen organization stays among the options when a new search no longer finds it, so the select shows what will be sent. */
export function pickerOptions(found: Ref[], suggestions: Ref[], chosen: Ref | null, chosenId: string, exclude?: string): Ref[] {
  const options = [...suggestions, ...found.filter((h) => !suggestions.some((s) => s.id === h.id))];
  if (chosen && chosen.id === chosenId && !options.some((h) => h.id === chosenId)) options.unshift(chosen);
  return options.filter((h) => h.id !== exclude);
}

/** Only the fields that differ from what the form opened with, so a save never puts back what someone else changed since. */
export function changedFields<T extends object>(opened: T, now: T): Partial<T> {
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => value !== opened[key as keyof T])) as Partial<T>;
}

/** Empty form fields are sent as null, never as ''. */
export const orNull = (value: string): string | null => value.trim() || null;

/** The body of a coverage answer. An appointment answer names the time shown, so the server can refuse it when the visit moved (409 visit_moved). */
export function coverageBody(check: CoverageCheck, answer: S['DecideCoverageCheckRequest']['status'], loa: string, notes: string): S['DecideCoverageCheckRequest'] {
  return {
    status: answer,
    ...(check.appointment ? { expected_starts_at: check.appointment.starts_at } : {}),
    loa_reference: answer === 'VERIFIED' ? orNull(loa) : null,
    notes: orNull(notes),
  };
}
