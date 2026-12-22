'use client';

/**
 * Who is signed in to the console. The source of truth is the server session:
 * GET /auth/me answers 200 (signed in), 401 MFA_REQUIRED (signed in, MFA still
 * to set up) or 401 (signed out).
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError, endSession, unwrap, type Account } from './api';

const CHECK_TIMEOUT_MS = 10_000;

type Status = 'loading' | 'signedOut' | 'mfaSetupRequired' | 'signedIn';

interface SessionValue {
  status: Status;
  account: Account | null;
  /** The pending second-factor challenge after a password sign-in (memory only). */
  mfaChallengeId: string | null;
  setMfaChallengeId: (id: string | null) => void;
  /** The last check got no usable answer (network, server error or time limit), so "signed out" is an assumption. */
  checkFailed: boolean;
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

  const [checkFailed, setCheckFailed] = useState(false);

  // Sign-in waits for this check: an answer that arrives after the CSRF cookie was fetched would replace the
  // session the token belongs to (419). A check that hangs is therefore aborted, not just ignored, so its
  // late answer can no longer set cookies. Any new request sent before the cookies exist must be waited for too.
  const refresh = useCallback(async () => {
    try {
      setAccount(unwrap(await api.GET('/auth/me', { signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) })));
      setStatus('signedIn');
      setCheckFailed(false);
    } catch (error) {
      const answer = error instanceof ApiError && error.status < 500 ? error : null;
      setAccount(null);
      setStatus(answer?.code === 'MFA_REQUIRED' ? 'mfaSetupRequired' : 'signedOut');
      setCheckFailed(!answer);
    }
  }, []);

  const signOut = useCallback(async () => {
    await endSession();
    setAccount(null);
    setStatus('signedOut');
  }, []);

  // One check per page load, even when React runs the effect twice (development).
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    // Initial session check against the server; state updates happen after the request resolves.
    void refresh();
  }, [refresh]);

  const value = useMemo(() => ({ status, account, mfaChallengeId, setMfaChallengeId, checkFailed, refresh, signOut }), [status, account, mfaChallengeId, checkFailed, refresh, signOut]);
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
