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

/** A synthetic signed-in member of staff. */
export const anAccount = (over: Partial<Schema<'AccountResource'>> = {}): Schema<'AccountResource'> => ({
  id: '01a1ec01-0000-7000-8000-00000000a001', email: 'admin@example.test', mobile_masked: null, email_verified: true, mobile_verified: false, status: 'ACTIVE',
  locale: 'en', roles: ['ADMIN'], profile: { first_name: 'Ada', middle_name: null, last_name: 'Admin' }, ...over,
});
