/**
 * The admin console's API client. Cookie session + CSRF (D-04): no token is
 * ever stored in JavaScript. Types come from the backend contract.
 */
import { ApiError, createApiClient, ensureCsrfCookie, newIdempotencyKey, unwrap, type components } from '@mediconnect/api-client';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8000/api/v1';

/**
 * The sign-in number: it goes up on every sign-in, sign-out and account change (lib/session.tsx calls
 * `startSignIn`). Nothing sent or answered under an earlier number reaches the app: a write compares it after
 * its CSRF request, every answer is compared again, and requests still open are aborted.
 */
let signIn = 0;
const open = new Set<AbortController>();

export const signInNumber = () => signIn;

/** Server clock minus this computer's, from the `Date` header of the last answer (config/cors.php exposes it), as the phone app does. */
let skew = 0;
/** The server's time, for deadlines: a computer clock that is wrong must not hide or end one. */
export const serverNow = () => Date.now() + skew;

export function startSignIn(): void {
  signIn += 1;
  open.forEach((c) => c.abort());
  open.clear();
}

export class SignInChanged extends Error {
  constructor() {
    super('Who is signed in changed, so this was stopped.');
    this.name = 'SignInChanged';
  }
}

/** Writes being prepared: a change of person now means they are dropped (review-6w10 m-3). */
let preparing = 0;
export const writesUnsent = () => preparing;

export const stillSignIn = (number: number) => {
  if (number !== signIn) throw new SignInChanged();
};

/** What lib/session.tsx knows about who is signed in here. */
export interface SessionCheck {
  /** The last confirmed account, sent as X-Account-Id: a safety check, never a sign-in. Null: leave it out. */
  account: () => string | null;
  /** Nothing when the request may go now; a write waits for a running session check, any request for the cover. */
  confirm: (write: boolean, signal?: AbortSignal) => Promise<void> | undefined;
  /** The server says another account is signed in (409 ACCOUNT_CHANGED). */
  changed: (refusedWrite?: boolean) => void;
}

let session: SessionCheck | null = null;
export const setSessionCheck = (check: SessionCheck | null) => {
  session = check;
};

/** The check failed, so nothing was sent. Not an unknown outcome: the request never left. */
export const notConfirmed = () =>
  new ApiError(0, { message: 'We could not confirm who is signed in, so nothing was sent. Check your connection and try again.', code: 'SESSION_UNCONFIRMED' });

async function fetchForSignIn(input: RequestInfo | URL): Promise<Response> {
  // openapi-fetch hands over one built Request.
  const request = input as Request;
  const number = signIn;
  // Its own controller, aborted by `startSignIn` and by the caller's signal (no AbortSignal.any: Safari before 17.4).
  const controller = new AbortController();
  const stop = () => controller.abort(request.signal.reason);
  if (request.signal.aborted) stop();
  request.signal.addEventListener('abort', stop);
  open.add(controller);
  try {
    const path = new URL(request.url).pathname;
    // Not on the check itself: it must be able to learn who is signed in.
    if (session && !path.endsWith('/auth/me')) {
      // Signing out is never held back: the header already stops it from ending somebody else's session.
      const wait = session.confirm(request.method !== 'GET' && !path.endsWith('/auth/logout'), controller.signal);
      if (wait) await wait;
      stillSignIn(number);
      const account = session.account();
      if (account) request.headers.set('X-Account-Id', account);
    }
    const response = await fetch(request, { signal: controller.signal });
    const date = Date.parse(response.headers.get('date') ?? '');
    if (!Number.isNaN(date)) skew = date - Date.now();
    // Read the body now, so an account change while it arrives is seen too.
    const body = await response.arrayBuffer();
    stillSignIn(number);
    if (response.status === 409 && errorCode(body) === 'ACCOUNT_CHANGED') {
      session?.changed(request.method !== 'GET');
      throw new SignInChanged();
    }
    return new Response(body.byteLength ? body : null, response);
  } catch (error) {
    if (!(error instanceof SignInChanged)) stillSignIn(number);
    throw error;
  } finally {
    open.delete(controller);
    request.signal.removeEventListener('abort', stop);
  }
}

function errorCode(body: ArrayBuffer): unknown {
  try {
    return (JSON.parse(new TextDecoder().decode(body)) as { code?: unknown } | null)?.code;
  } catch {
    return undefined;
  }
}

export const api = createApiClient({ baseUrl: API_URL, credentials: 'include', csrf: true, fetch: fetchForSignIn });

/** Sanctum's CSRF cookie before a state-changing request. */
export async function prepareWrites(): Promise<void> {
  const number = signIn;
  preparing += 1;
  try {
    await ensureCsrfCookie(API_URL);
  } finally {
    preparing -= 1;
  }
  // The cookie belongs to whoever is signed in now, so it cannot stop an earlier person's form.
  stillSignIn(number);
}

export { ApiError, newIdempotencyKey, unwrap };

const LOGOUT_TIMEOUT_MS = 10_000;

async function logout(): Promise<void> {
  // A 401 here (a proxy, say) is not an answer about the session: it throws, because no logout was sent.
  await ensureCsrfCookie(API_URL, (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS) }));
  const result = await api.POST('/auth/logout', { signal: AbortSignal.timeout(LOGOUT_TIMEOUT_MS) });
  if (result.response.status !== 401) unwrap(result);
}

/**
 * Ends the server session. Resolves only when the server says it is over (success, or 401 to the logout: there
 * was none). The session cookie is HttpOnly, so on any other outcome, a time limit included, the person may
 * still be signed in and this throws. 419 (stale CSRF token) is retried once with a fresh token.
 */
export async function endSession(): Promise<void> {
  await logout().catch((error) => {
    if (error instanceof ApiError && error.status === 419) return logout();
    throw error;
  });
}
export type Account = components['schemas']['AccountResource'];
export type AdminUser = components['schemas']['AdminUserResource'];

/** The user closed the step-up dialog: nothing was sent. */
export class StepUpCancelled extends Error {
  constructor() {
    super('Verification cancelled. Nothing was changed.');
    this.name = 'StepUpCancelled';
  }
}

/** A message that is safe to show: never server internals. */
export function userMessage(error: unknown): string {
  if (error instanceof StepUpCancelled || error instanceof SignInChanged) return error.message;
  if (error instanceof ApiError) {
    if (error.status >= 500 || error.code === 'SERVER_ERROR') return 'Something went wrong on our side. Please try again.';
    if (error.code === 'RATE_LIMITED') return 'Too many attempts. Please wait a few minutes and try again.';
    if (error.status === 403) return 'You do not have permission to do this.';
    const first = Object.values(error.errors)[0]?.[0];
    return first ?? error.message;
  }
  return 'We could not reach the MediConnect API. Check your connection and try again.';
}

export function fieldError(error: unknown, field: string): string | undefined {
  return error instanceof ApiError ? error.errors[field]?.[0] : undefined;
}

export function isStepUpRequired(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'STEP_UP_REQUIRED';
}

/** "18 Nov 2026, 9:05 AM", in Manila time unless a clinic's zone is given. */
export function formatDateTime(iso: string | null | undefined, timeZone = 'Asia/Manila'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('en-PH', { timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(d);
}
