'use client';

/**
 * The unread notification count shown in the console navigation. Asked again on each page and when the tab
 * comes back; no polling, so an open tab does not keep a staff session alive by itself.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { ApiError } from '@/lib/api';
import { fetchNotifications, REQUEST_TIMEOUT_MS } from '@/lib/notifications';
import { useSession } from '@/lib/session';

export interface Unread {
  /** Null: not known, which is not the same as none. */
  count: number | null;
  set: (count: number | null) => void;
}

export const UnreadContext = createContext<Unread>({ count: null, set: () => {} });
export const useUnread = () => useContext(UnreadContext);

export function useUnreadCount(pathname: string): Unread {
  const [count, setCount] = useState<number | null>(null);
  const set = useCallback((next: number | null) => setCount(next), []);
  const { refresh } = useSession();
  useEffect(() => {
    // The notifications page reports the count from its own load.
    if (pathname === '/notifications') return;
    // Aborted, not just ignored, when replaced or left: a late answer could still set cookies.
    let current: AbortController | null = null;
    const load = () => {
      current?.abort();
      const mine = (current = new AbortController());
      const limit = setTimeout(() => mine.abort(), REQUEST_TIMEOUT_MS);
      fetchNotifications(undefined, mine.signal)
        .then((page) => { if (!mine.signal.aborted) setCount(page.unread); })
        .catch((error) => {
          if (current !== mine) return;
          // A count that cannot be read is left out; the page itself says what went wrong.
          setCount(null);
          if (error instanceof ApiError && error.status === 401) void refresh();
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
  }, [pathname, refresh]);
  return { count, set };
}
