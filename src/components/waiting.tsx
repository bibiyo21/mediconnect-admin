'use client';

/**
 * Bookings that wait for the clinic's answer, for the count in the navigation and the list on Appointments: one request to
 * GET /appointments/awaiting-answer, which has its own limit. Only Appointments asks for the bookings; every other page asks for the
 * numbers alone, so no patient is read for them. Asked again on a page change, when the tab comes back, and after Refresh or an answer.
 * No polling, like the unread count, so an open tab does not keep a staff session alive.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { waitingNow, type AwaitingAnswer } from '@/lib/approvals';
import type { Appointment } from '@/lib/appointments';
import { api, ApiError, serverNow, unwrap } from '@/lib/api';
import { REQUEST_TIMEOUT_MS } from '@/lib/notifications';
import { useSession } from '@/lib/session';

export interface Waiting {
  /** Null: not known, which is not the same as none. */
  count: number | null;
  /** The count is a minimum. */
  atLeast: boolean;
  /** The first bookings by deadline; null away from Appointments and until they are read. */
  rows: Appointment[] | null;
  more: boolean;
  /**
   * The last check failed. Said only to somebody who has seen a booking wait here: with clinic approval switched off nothing waits, and
   * the pages stay as they were. Say it always once approval is switched on.
   */
  unchecked: boolean;
  /** The server's time the numbers above are judged at. */
  now: number;
  refresh: () => void;
  /** A Refresh that has no answer yet. */
  refreshing: boolean;
}

const UNKNOWN = { count: null, atLeast: false, rows: null, more: false };

export const WaitingContext = createContext<Waiting>({ ...UNKNOWN, unchecked: false, now: 0, refresh: () => {}, refreshing: false });
export const useWaiting = () => useContext(WaitingContext);

/**
 * The server's time, moving on once a minute while `running`, for "time left" without asking the server. `read` is what the time is shown
 * beside: a new read takes a new time, so a page never says there is time left next to an answer that says there is none.
 */
export function useNow(running: boolean, read?: unknown): number {
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(serverNow());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [running, read]);
  return now;
}

async function fetchWaiting(withRows: boolean, signal: AbortSignal): Promise<AwaitingAnswer> {
  try {
    // `rows=0`, not `false`: the API takes 0 and 1.
    return unwrap(await api.GET('/appointments/awaiting-answer', { signal, params: { query: withRows ? {} : { rows: 0 as unknown as boolean } } })) as AwaitingAnswer;
  } catch (error) {
    // Somebody who may not answer bookings has none waiting for them.
    if (error instanceof ApiError && error.status === 403) return { count: 0, nearest_confirm_by: null };
    throw error;
  }
}

export function useWaitingBookings(pathname: string, enabled: boolean): Waiting {
  const [data, setData] = useState<AwaitingAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState(false);
  const [asked, setAsked] = useState(0);
  const [settled, setSettled] = useState(0);
  const { refresh: checkSession } = useSession();
  const now = useNow(Boolean(data?.count), data);
  useEffect(() => {
    if (!enabled) return;
    // Aborted, not just ignored, when replaced or left.
    let current: AbortController | null = null;
    const load = () => {
      current?.abort();
      const mine = (current = new AbortController());
      const limit = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      fetchWaiting(pathname === '/appointments', mine.signal)
        .then((next) => {
          if (current !== mine) return;
          setData(next);
          setFailed(false);
          if (waitingNow(next, serverNow()).count) setSeen(true);
        })
        .catch((error) => {
          if (current !== mine) return;
          setData(null);
          setFailed(true);
          if (error instanceof ApiError && error.status === 401) void checkSession();
        })
        .finally(() => {
          clearTimeout(limit);
          if (current === mine) setSettled(asked);
        });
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
  return { ...(data ? waitingNow(data, now) : UNKNOWN), unchecked: failed && seen, now, refresh, refreshing: asked !== settled };
}
