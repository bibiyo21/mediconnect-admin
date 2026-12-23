'use client';

/**
 * Who is signed in to the console. The source of truth is the server session:
 * GET /auth/me answers 200 (signed in), 401 MFA_REQUIRED (signed in, MFA still
 * to set up) or 401 (signed out). Anything else says nothing about the session:
 * `unavailable`, never "signed out".
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, Notice } from '@/components/ui';
import { api, ApiError, endSession, notConfirmed, setSessionCheck, SignInChanged, startSignIn, unwrap, writesUnsent, type Account } from './api';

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
  /** Resolves with the id of the account the server names, or null. */
  refresh: () => Promise<string | null>;
  /** Recovery codes left the screen before anyone said they were saved: say so wherever the person lands. */
  codesLost: () => void;
  /** Throws when the server could not end the session; the person is then still signed in. */
  signOut: () => Promise<void>;
  /** The server accepted a sign-in: tell other windows now, not after the check, which may fail. */
  announce: () => void;
}

const Ctx = createContext<SessionValue | null>(null);

/** Roles that may use the console (the API enforces each permission again). */
export const CONSOLE_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT', 'FINANCE_OFFICER', 'MODERATOR', 'CLINIC_MANAGER', 'CLINIC_STAFF'];

/** Roles that see the platform-wide admin sections (the rest work inside their clinics). */
export const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT', 'FINANCE_OFFICER', 'MODERATOR'];

/** A modal dialog of its own, so it also lies over a dialog the hidden page had open. */
function Cover({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const show = () => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  };
  useEffect(show, []);
  return (
    // Escape does not uncover: the page behind stays hidden either way, so the message must stay too.
    <dialog ref={dialog} className="dialog" aria-labelledby="cover-title" onCancel={(e) => e.preventDefault()} onClose={show}>
      <div className="stack">
        <h1 id="cover-title">Checking your sign-in</h1>
        {failed ? (
          <Notice tone="warning">
            <div className="stack">
              <span>We could not check who is signed in. Nothing is shown or saved until we can.</span>
              <Button type="button" variant="secondary" onClick={onRetry}>Try again</Button>
            </div>
          </Notice>
        ) : <p role="status" className="muted">Checking who is signed in…</p>}
      </div>
    </dialog>
  );
}

/** Waits for `promise`, but no longer than the request's own signal allows. */
function unlessAborted(promise: Promise<void> | undefined, signal?: AbortSignal): Promise<void> | undefined {
  if (!signal || !promise) return promise;
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    });
  });
}

export const MOVED_ACCOUNT = 'Another account is now signed in here. Your last action was not carried out.';
export const CODES_LOST = 'Recovery codes were closed before anyone confirmed they were saved. They cannot be shown again. You can make a new set under "Recovery codes". If you have lost your authenticator app, ask a Super Admin to reset two-step verification.';

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [account, setAccount] = useState<Account | null>(null);
  const [mfaChallengeId, setMfaChallengeId] = useState<string | null>(null);

  const [checking, setChecking] = useState(true);
  // Each check and sign-out takes a new number: an older answer is dropped, and its request is aborted.
  const latest = useRef(0);
  const inFlight = useRef<AbortController | null>(null);

  // Another window of this browser shares the session cookie, so it must hear when who is signed in changes
  // here (A signs out, B signs in). Only a signal is sent, never who it is.
  const channel = useRef<BroadcastChannel | null>(null);
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const opened = (channel.current = new BroadcastChannel('mediconnect-session'));
    return () => {
      opened.close();
      channel.current = null;
    };
  }, []);

  // Who the server last said is signed in here (undefined: not known). A change starts a new sign-in number.
  const who = useRef<string | null | undefined>(undefined);
  const became = useCallback((id: string | null, quiet = false) => {
    if (who.current !== undefined && who.current !== id) {
      startSignIn();
      // Not when another window told us: an echo would cover the window where somebody has just signed in.
      if (!quiet) channel.current?.postMessage('changed');
    }
    who.current = id;
  }, []);

  const announce = useCallback(() => {
    channel.current?.postMessage('changed');
    if (who.current) startSignIn();
    who.current = undefined;
  }, []);

  // The cover: the page stays mounted, hidden and unusable, until the check says whose it is.
  const [cover, setCover] = useState<'checking' | 'failed' | null>(null);
  const lifted = useRef<{ promise: Promise<void>; done: () => void } | null>(null);
  // Goes up when the covered page turns out to be somebody else's: everything on it is built again.
  const [page, setPage] = useState(0);
  // A save or sign-out of this window was held or turned away over who is signed in. Said once, if it turns out
  // to be somebody else.
  const refused = useRef(false);
  const [lost, setLost] = useState(false);
  const codesLost = useCallback(() => setLost(true), []);
  const [moved, setMoved] = useState(false);
  const running = useRef<Promise<string | null> | null>(null);
  const failed = useRef(false);
  // The last answer was "signed in, MFA still to set up". It names no account, so a change there cannot be
  // compared: the page is covered and built again (review-6w9 m-1).
  const mfa = useRef(false);

  // Where the keyboard was when the page was covered; given back if the same page comes back.
  const focusBack = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (cover || !focusBack.current) return;
    if (focusBack.current.isConnected) focusBack.current.focus();
    focusBack.current = null;
  }, [cover]);

  const uncover = useCallback(() => {
    const held = lifted.current;
    if (!held) return;
    lifted.current = null;
    setCover(null);
    held.done();
  }, []);

  // Sign-in waits for this check: an answer that arrives after the CSRF cookie was fetched would replace the
  // session the token belongs to (419). A check that hangs is therefore aborted, not just ignored, so its
  // late answer can no longer set cookies. Any new request sent before the cookies exist must be waited for too.
  const refresh = useCallback((): Promise<string | null> => {
    const turn = ++latest.current;
    inFlight.current?.abort();
    const controller = (inFlight.current = new AbortController());
    setChecking(true);
    if (lifted.current) setCover('checking');
    // A timer, not AbortSignal.any: Safari before 17.4 lacks it.
    const limit = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
    // A check that was replaced is over only when its replacement is.
    const settled = async () => {
      await running.current;
      return who.current ?? null;
    };
    const check = (async (): Promise<string | null> => {
      try {
        const me = unwrap(await api.GET('/auth/me', { signal: controller.signal }));
        if (turn !== latest.current) return settled();
        const covered = lifted.current !== null;
        if (covered && who.current !== me.id) setPage((n) => n + 1);
        if (typeof who.current === 'string' && who.current !== me.id) setMoved(refused.current || writesUnsent() > 0);
        refused.current = false;
        mfa.current = false;
        became(me.id, covered);
        failed.current = false;
        running.current = null;
        setAccount(me);
        setStatus('signedIn');
        uncover();
      } catch (error) {
        if (turn !== latest.current) return settled();
        const answer = error instanceof ApiError && error.status === 401 ? error : null;
        failed.current = !answer;
        running.current = null;
        if (answer) {
          const covered = lifted.current !== null;
          if (covered) setPage((n) => n + 1);
          setMoved(false);
          refused.current = false;
          mfa.current = answer.code === 'MFA_REQUIRED';
          became(null, covered);
          setAccount(null);
          setStatus(answer.code === 'MFA_REQUIRED' ? 'mfaSetupRequired' : 'signedOut');
          uncover();
        } else {
          if (lifted.current) setCover('failed');
          // A passing failure changes nothing for a session already open: the page and its form stay. "Signed out"
          // is not kept: the check that follows a sign-in may have failed with the session open.
          setStatus((prev) => (prev === 'loading' || prev === 'signedOut' ? 'unavailable' : prev));
        }
      } finally {
        clearTimeout(limit);
      }
      setChecking(false);
      return who.current ?? null;
    })();
    running.current = check;
    return check;
  }, [became, uncover]);

  const signOut = useCallback(async () => {
    await endSession();
    latest.current += 1;
    inFlight.current?.abort();
    running.current = null;
    setChecking(false);
    became(null);
    mfa.current = false;
    setMoved(false);
    setAccount(null);
    setStatus('signedOut');
    uncover();
  }, [became, uncover]);

  // Coming back to a signed-in tab checks again: the session may have ended, or another account may have
  // signed in. Not when signed out: a check then could replace the session a sign-in is about to use.
  // MFA set-up too: recovery codes must not stay on screen for whoever signed in meanwhile (review-6w10 m-2).
  useEffect(() => {
    if (status !== 'signedIn' && status !== 'mfaSetupRequired') return;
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

  // Another window, or the server (409), says who is signed in changed. A page that is up is covered until
  // the check answers; if it fails the cover stays ("Try again"), unlike a focus or tab-return check.
  const statusNow = useRef(status);
  useEffect(() => {
    statusNow.current = status;
  }, [status]);
  const changed = useCallback((refusedWrite?: boolean) => {
    if (refusedWrite) refused.current = true;
    // `who`, not the rendered status: React may not have caught up with the last check yet (review-6w9 m-2).
    if (typeof who.current === 'string' || mfa.current) {
      if (!lifted.current) {
        focusBack.current = document.activeElement as HTMLElement | null;
        let done!: () => void;
        lifted.current = { promise: new Promise<void>((resolve) => (done = resolve)), done };
      }
    } else {
      who.current = undefined;
    }
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setSessionCheck({
      account: () => (lifted.current ? null : (who.current ?? null)),
      confirm: (write, signal) => {
        const mine = who.current;
        const covered = lifted.current;
        const unsure = running.current !== null || failed.current;
        // Signed in but the account not known: a write waits for the check too.
        const unknown = mine === undefined && statusNow.current === 'signedIn';
        if (!covered && !(write && (((typeof mine === 'string' || mfa.current) && unsure) || unknown))) return undefined;
        return (async () => {
          if (write) {
            // Marked before the wait: the check that drops this write is the one that says so.
            refused.current = true;
            if (!running.current) void refresh();
            while (running.current) await running.current;
            if (failed.current || lifted.current) throw notConfirmed();
          } else {
            // A read keeps its own time limit while it waits (review-6w9 m-3).
            await unlessAborted(covered?.promise, signal);
          }
          if (who.current !== mine) throw new SignInChanged();
        })();
      },
      changed,
    });
    return () => setSessionCheck(null);
  }, [refresh, changed]);

  useEffect(() => {
    // Not while signed out: a check then could replace the session a sign-in is about to use.
    if (status === 'signedOut') return;
    const check = () => void refresh();
    const opened = channel.current;
    if (status === 'signedIn' || status === 'mfaSetupRequired') window.addEventListener('focus', check);
    const heard = () => changed();
    opened?.addEventListener('message', heard);
    return () => {
      window.removeEventListener('focus', check);
      opened?.removeEventListener('message', heard);
    };
  }, [status, refresh, changed]);

  const value = useMemo(() => ({ status, account, mfaChallengeId, setMfaChallengeId, checking, refresh, signOut, announce, codesLost }), [status, account, mfaChallengeId, checking, refresh, signOut, announce, codesLost]);
  return (
    <Ctx.Provider value={value}>
      {cover ? <Cover failed={cover === 'failed'} onRetry={() => void refresh()} /> : null}
      {moved && !cover ? (
        <Notice tone="warning">
          <div className="stack">
            <span>{MOVED_ACCOUNT}</span>
            <Button type="button" variant="secondary" onClick={() => setMoved(false)}>Dismiss</Button>
          </div>
        </Notice>
      ) : null}
      {lost && !cover ? (
        <Notice tone="warning">
          <div className="stack">
            <span>{CODES_LOST}</span>
            <Button type="button" variant="secondary" onClick={() => setLost(false)}>Dismiss</Button>
          </div>
        </Notice>
      ) : null}
      <div key={page} hidden={cover !== null} inert={cover !== null} style={cover ? undefined : { display: 'contents' }}>
        {children}
      </div>
    </Ctx.Provider>
  );
}

export function useSession(): SessionValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useSession outside SessionProvider');
  return value;
}

export function hasRole(account: Account | null, ...roles: string[]): boolean {
  return Boolean(account?.roles.some((r) => roles.includes(r)));
}
