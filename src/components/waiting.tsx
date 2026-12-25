'use client';

/**
 * Bookings that wait for the clinic's answer, for the count in the navigation and the list on Appointments. Asked again on each page,
 * when the tab comes back and after an answer; no polling, like the unread count, so an open tab does not keep a staff session alive.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { waitingRows } from '@/lib/approvals';
import type { Appointment } from '@/lib/appointments';
import type { ClinicSummary } from '@/lib/clinics';
import { api, ApiError, unwrap } from '@/lib/api';
import { REQUEST_TIMEOUT_MS } from '@/lib/notifications';
import { useSession } from '@/lib/session';

export interface Waiting {
  /** Null: not known, which is not the same as none. */
  rows: Appointment[] | null;
  /** A clinic has more than one page of them, so there are at least this many. */
  more: boolean;
  failed: boolean;
  refresh: () => void;
}

export const WaitingContext = createContext<Waiting>({ rows: null, more: false, failed: false, refresh: () => {} });
export const useWaiting = () => useContext(WaitingContext);

/** The time, moving on once a minute while `running`, for "time left" without asking the server. */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => { clearTimeout(first); clearInterval(timer); };
  }, [running]);
  return now;
}

/** The first page of each of the person's clinics: the API lists per clinic and gives no total. */
async function fetchWaiting(signal: AbortSignal): Promise<{ rows: Appointment[]; more: boolean }> {
  const clinics = unwrap(await api.GET('/me/clinics', { signal })) as ClinicSummary[];
  const pages = await Promise.all(clinics.map(async (clinic) => {
    try {
      const result = await api.GET('/appointments', { signal, params: { query: { as: 'clinic', clinic_id: clinic.id, status: 'PENDING_CONFIRMATION' } as never } });
      return { rows: unwrap(result) as Appointment[], more: Boolean((result.data as { meta?: { next_cursor: string | null } } | undefined)?.meta?.next_cursor) };
    } catch (error) {
      // A clinic whose appointments this person may not see has none for them to answer.
      if (error instanceof ApiError && error.status === 403) return { rows: [], more: false };
      throw error;
    }
  }));
  return { rows: pages.flatMap((p) => p.rows), more: pages.some((p) => p.more) };
}

export function useWaitingBookings(pathname: string, enabled: boolean): Waiting {
  const [data, setData] = useState<{ rows: Appointment[]; more: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [asked, setAsked] = useState(0);
  const { refresh: checkSession } = useSession();
  const now = useNow(Boolean(data?.rows.length));
  useEffect(() => {
    if (!enabled) return;
    // Aborted, not just ignored, when replaced or left.
    let current: AbortController | null = null;
    const load = () => {
      current?.abort();
      const mine = (current = new AbortController());
      const limit = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      fetchWaiting(mine.signal)
        .then((next) => { if (current === mine) { setData(next); setFailed(false); } })
        .catch((error) => {
          if (current !== mine) return;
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
  return { rows: data ? waitingRows(data.rows, now) : null, more: data?.more ?? false, failed, refresh };
}
