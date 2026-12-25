'use client';

/**
 * Bookings that wait for the clinic's answer, for the count in the navigation and the list on Appointments. Asked again on a page change
 * or when the tab comes back, unless the last answer is under a minute old (the count shares the person's reading limit), and at once after
 * Refresh or an answer. No polling, like the unread count, so an open tab does not keep a staff session alive.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { waitingRows } from '@/lib/approvals';
import type { Appointment } from '@/lib/appointments';
import type { ClinicSummary } from '@/lib/clinics';
import { api, ApiError, serverNow, SignInChanged, unwrap } from '@/lib/api';
import { REQUEST_TIMEOUT_MS } from '@/lib/notifications';
import { useSession } from '@/lib/session';

export interface Waiting {
  /** Null: not known, which is not the same as none. */
  rows: Appointment[] | null;
  /** A clinic has more than one page of them, so there are at least this many. */
  more: boolean;
  /**
   * The last check did not reach every clinic ('some') or failed ('all'). Said only to somebody who has seen a booking wait here: with
   * clinic approval switched off nothing waits, and the pages stay as they were. Say it always once approval is switched on.
   */
  unchecked: 'some' | 'all' | null;
  severalClinics: boolean;
  refresh: () => void;
}

export const WaitingContext = createContext<Waiting>({ rows: null, more: false, unchecked: null, severalClinics: false, refresh: () => {} });
export const useWaiting = () => useContext(WaitingContext);

/** The server's time, moving on once a minute while `running`, for "time left" without asking the server. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(serverNow());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [running]);
  return now;
}

/** How long an answer is good enough for a page change or a tab return. */
const FRESH_MS = 60_000;

interface Answer {
  rows: Appointment[];
  more: boolean;
  /** A clinic did not answer, so there may be more than these. */
  missing: boolean;
  clinics: number;
}

/** The first page of each of the person's clinics: the API lists per clinic and gives no total. */
async function fetchWaiting(signal: AbortSignal): Promise<Answer> {
  const clinics = unwrap(await api.GET('/me/clinics', { signal })) as ClinicSummary[];
  let failure: unknown;
  const pages = await Promise.all(clinics.map(async (clinic) => {
    try {
      const result = await api.GET('/appointments', { signal, params: { query: { as: 'clinic', clinic_id: clinic.id, status: 'PENDING_CONFIRMATION' } as never } });
      return { rows: unwrap(result) as Appointment[], more: Boolean((result.data as { meta?: { next_cursor: string | null } } | undefined)?.meta?.next_cursor) };
    } catch (error) {
      // Who is signed in is in doubt: nothing of this check may be shown.
      if (error instanceof SignInChanged || (error instanceof ApiError && error.status === 401)) throw error;
      // A clinic whose appointments this person may not see has none for them to answer.
      if (error instanceof ApiError && error.status === 403) return { rows: [], more: false };
      failure = error;
      return null;
    }
  }));
  const answered = pages.filter((p) => p !== null);
  if (clinics.length && !answered.length) throw failure;
  return { rows: answered.flatMap((p) => p.rows), more: answered.some((p) => p.more), missing: answered.length < pages.length, clinics: clinics.length };
}

export function useWaitingBookings(pathname: string, enabled: boolean): Waiting {
  const [data, setData] = useState<Answer | null>(null);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState(false);
  const [asked, setAsked] = useState(0);
  /** The last answer and which request for one (`asked`) it met. Per account: the hook is mounted anew for another one. */
  const last = useRef<{ asked: number; at: number } | null>(null);
  const { refresh: checkSession } = useSession();
  const now = useNow(Boolean(data?.rows.length));
  useEffect(() => {
    if (!enabled) return;
    // Aborted, not just ignored, when replaced or left.
    let current: AbortController | null = null;
    const load = () => {
      const held = last.current;
      const age = held ? Date.now() - held.at : -1;
      if (held?.asked === asked && age >= 0 && age < FRESH_MS) return;
      current?.abort();
      const mine = (current = new AbortController());
      const limit = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      fetchWaiting(mine.signal)
        .then((next) => {
          if (current !== mine) return;
          last.current = { asked, at: Date.now() };
          setData(next);
          setFailed(false);
          if (waitingRows(next.rows, serverNow()).length) setSeen(true);
        })
        .catch((error) => {
          if (current !== mine) return;
          last.current = null;
          setData(null);
          setFailed(true);
          if (error instanceof ApiError && error.status === 401) void checkSession();
        })
        .finally(() => clearTimeout(limit));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      const left = current;
      current = null;
      left?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pathname, enabled, asked, checkSession]);

  const refresh = useCallback(() => setAsked((n) => n + 1), []);
  const unchecked = !seen ? null : failed ? 'all' : data?.missing ? 'some' : null;
  return { rows: data ? waitingRows(data.rows, now) : null, more: data?.more ?? false, unchecked, severalClinics: (data?.clinics ?? 0) > 1, refresh };
}
