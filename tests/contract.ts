/**
 * The generated API contract (shared/, never hand-written), for made-up answers in unit and browser tests
 * (technical debt row 12, T3). Every `ok` helper takes its type as `ok<Data<'/path'>>(...)`; with none it
 * accepts nothing. A fixture kept in a variable is annotated too, so that an extra field is refused as well.
 * Checked by `pnpm typecheck` only: the tests themselves do not read the types.
 */
import type { components, paths } from '@mediconnect/api-client';

export type Schema<N extends keyof components['schemas']> = components['schemas'][N];

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** The envelope inside a documented response. Some are listed as "envelope or string": only the envelope counts. */
type Envelope<R> = R extends { content: { 'application/json': infer B } } ? Extract<B, { data: unknown }> : never;

/** The envelope's `data` on success. */
export type Data<P extends keyof paths, M extends Method = 'get'> = paths[P][M] extends { responses: infer R }
  ? NothingIfString<Envelope<R[keyof R & (200 | 201 | 202)]>['data']>
  : never;

/**
 * An answer with no data is sent as `data: {}` (backend ApiResponse::success), which the contract calls a string.
 * No endpoint answers with a bare string, so a plain `string` here means "no data".
 */
type NothingIfString<D> = string extends D ? Record<string, never> : D;

/** Only the fields a unit test needs, still checked by name and type: for a function that reads just those. */
export type Part<T> = T extends (infer U)[] ? Part<U>[] : T extends object ? { [K in keyof T]?: Part<T[K]> } : T;

/**
 * A sign-in answer as a browser gets it. The contract lists `tokens` as always there, but the backend only adds
 * them for clients without a cookie session (IssuedSession::toArray), so the console never receives them.
 */
export type Cookie<T> = T extends { tokens: unknown } ? Omit<T, 'tokens'> : T;

/**
 * `K` may be null, which the contract does not say: the column is nullable and the backend passes it through
 * (backend/, 2026-12-25). Drop a use once the contract says so.
 */
export type Nullable<T, K extends keyof T> = Omit<T, K> & { [P in K]: T[P] | null };

/** An account under review as the API sends it: the first history row has no earlier status, and a reason is optional. */
export type ReviewedDoctor = Omit<Schema<'AdminDoctorResource'>, 'verification_history'> & {
  verification_history: Nullable<Schema<'AdminDoctorResource'>['verification_history'][number], 'from_status' | 'reason'>[];
};

/** An audit row: system events have no actor or request. */
export type AuditRow = Nullable<Data<'/admin/audit-logs'>[number], 'actor_user_id' | 'actor_roles' | 'request_id'>;

/** An HMO as staff read it: three columns may be null and `is_active` is a boolean (the contract says string). */
export type AdminHmo = Nullable<Omit<Schema<'AdminHmoResource'>, 'is_active'>, 'ic_license_number' | 'source_reference' | 'merged_into_hmo_id'> & { is_active: boolean };

/** A submitted HMO name: `candidates` is a list (the contract says string) and nobody may have reviewed it yet. */
export type HmoSubmission = Nullable<Omit<Schema<'AdminHmoSubmissionResource'>, 'candidates'>, 'reviewed_by'> & { candidates: Data<'/hmos/match', 'post'>['candidates'] };

/** A synthetic signed-in member of staff. */
export const anAccount = (over: Partial<Schema<'AccountResource'>> = {}): Schema<'AccountResource'> => ({
  id: '01a1ec01-0000-7000-8000-00000000a001', email: 'admin@example.test', mobile_masked: null, email_verified: true, mobile_verified: false, status: 'ACTIVE',
  locale: 'en', roles: ['ADMIN'], profile: { first_name: 'Ada', middle_name: null, last_name: 'Admin' }, ...over,
});

/**
 * The server also offers `waive_fee` in `allowed_actions` (booking fees increment 12), which the published list leaves out
 * (backend AppointmentDetailResource, backend ea3e885). Drop this once the contract names it.
 */
export type WithWaive<T extends { allowed_actions: string[] }> = Omit<T, 'allowed_actions'> & { allowed_actions: (T['allowed_actions'][number] | 'waive_fee')[] };
