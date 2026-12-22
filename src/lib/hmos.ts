import type { components } from '@mediconnect/api-client';
import { ApiError, userMessage } from './api';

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
  return userMessage(error);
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
