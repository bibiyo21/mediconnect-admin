'use client';

/**
 * Who is signed in to the console. The source of truth is the server session:
 * GET /auth/me answers 200 (signed in), 401 MFA_REQUIRED (signed in, MFA still
 * to set up) or 401 (signed out). Anything else says nothing about the session:
 * `unavailable`, never "signed out".
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, endSession, startSignIn, unwrap, type Account } from './api';

const CHECK_TIMEOUT_MS = 10_000;

type Status = 'loading' | 'unavailable' | 'signedOut' | 'mfaSetupRequired' | 'signedIn';

interface SessionValue {
  status: Status;
  account: Account | null;
  /** The pending second-factor challenge after a password sign-in (memory only). */
  mfaChallengeId: string | null;
  setMfaChallengeId: (id: string | null) => void;
  /** A check is on its way: sign-in waits for it (see `refresh`). */
  checking: boolean;
  refresh: () => Promise<void>;
  /** Throws when the server could not end the session; the person is then still signed in. */
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionValue | null>(null);

/** Roles that may use the console (the API enforces each permission again). */
export const CONSOLE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT', 'FINANCE_OFFICER', 'MODERATOR', 'CLINIC_MANAGER', 'CLINIC_STAFF'];

/** Roles that see the platform-wide admin sections (the rest work inside their clinics). */
export const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT', 'FINANCE_OFFICER', 'MODERATOR'];

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [account, setAccount] = useState<Account | null>(null);
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);

  const [checking, setChecking] = useState(true);
  // Each check and sign-out takes a new number: an older answer is dropped, and its request is aborted.
  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  // Who the server last said is signed in here (undefined: not known). A change starts a new sign-in number.
  const who = useRef<string | null | undefined>(undefined);
  const became = useCallback((id: string | null) => {
    if (who.current !== undefined && who.current !== id) startSignIn();
    who.current = id;
  }, []);

  // Sign-in waits for this check: an answer that arrives after the CSRF cookie was fetched would replace the
  // session the token belongs to (419). A check that hangs is therefore aborted, not just ignored, so its
  // late answer can no longer set cookies. Any new request sent before the cookies exist must be waited for too.
  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    inFlight.current?.abort();
    const controller = (inFlight.current = new AbortController());
    setChecking(true);
    // A timer, not AbortSignal.any: Safari before 17.4 lacks it.
    const limit = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    try {
      const me = unwrap(await api.GET('/auth/me', { signal: controller.signal }));
      if (turn !== latest.current) return;
      became(me.id);
      setAccount(me);
      setStatus('signedIn');
    } catch (error) {
      if (turn !== latest.current) return;
      const answer = error instanceof ApiError && error.status === 401 ? error : null;
      if (answer) {
        became(null);
        setAccount(null);
        setStatus(answer.code === 'MFA_REQUIRED' ? 'mfaSetupRequired' : 'signedOut');
      } else {
        // A passing failure changes nothing for a session already open: the page and its form stay. "Signed out"
        // is not kept: the check that follows a sign-in may have failed with the session open.
        setStatus((prev) => (prev === 'loading' || prev === 'signedOut' ? 'unavailable' : prev));
      }
    } finally {
      clearTimeout(limit);
    }
    setChecking(false);
  }, [became]);

  const signOut = useCallback(async () => {
    await endSession();
    latest.current += 1;
    inFlight.current?.abort();
    setChecking(false);
    became(null);
    setAccount(null);
    setStatus('signedOut');
  }, [became]);

  // Coming back to a signed-in tab checks again: the session may have ended, or another account may have
  // signed in. Not when signed out: a check then could replace the session a sign-in is about to use.
  useEffect(() => {
    if (status !== 'signedIn') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [status, refresh]);

  // One check per page load, even when React runs the effect twice (development).
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // Initial session check against the server; state updates happen after the request resolves.
    void refresh();
  }, [refresh]);

  const identity = status === 'signedIn' ? (account?.id ?? null) : status === 'signedOut' ? null : undefined;
  // Another window of this browser shares the session cookie, so it must hear when who is signed in changes
  // here (A signs out, B signs in) and drop what it holds. Only a signal is sent, never who it is.
  const channel = useRef<BroadcastChannel | null>(null);
  const known = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const opened = (channel.current = new BroadcastChannel('mediconnect-session'));
    return () => {
      opened.close();
      channel.current = null;
    };
  }, []);
  useEffect(() => {
    if (identity === undefined) return;
    if (known.current !== undefined && known.current !== identity) channel.current?.postMessage('changed');
    known.current = identity;
  }, [identity]);
  // Only a signed-in or covered window holds anything to drop, and a check while signed out could replace a sign-in.
  const covered = useRef(false);
  useEffect(() => {
    if (status === 'signedIn' || status === 'signedOut') covered.current = false;
    if (status !== 'signedIn' && !covered.current) return;
    const check = () => void refresh();
    // Another window says who is signed in changed: cover the page until the check answers. A check that fails
    // leaves it covered ("Try again"), unlike a focus or tab-return check, which keeps the page.
    const changed = () => {
      covered.current = true;
      startSignIn();
      who.current = undefined;
      // The other window already told everyone: no echo.
      known.current = undefined;
      setStatus('loading');
      setAccount(null);
      void refresh();
    };
    const opened = channel.current;
    window.addEventListener('focus', check);
    opened?.addEventListener('message', changed);
    return () => {
      window.removeEventListener('focus', check);
      opened?.removeEventListener('message', changed);
    };
  }, [status, refresh]);

  const value = useMemo(() => ({ status, account, mfaChallengeId, setMfaChallengeId, checking, refresh, signOut }), [status, account, mfaChallengeId, checking, refresh, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}

export function hasRole(account: Account | null, ...roles: string[]): boolean {
  return Boolean(account?.roles.some((r) => roles.includes(r)));
}
