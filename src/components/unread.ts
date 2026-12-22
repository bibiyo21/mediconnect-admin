'use client';

/**
 * The unread notification count shown in the console navigation. Asked again on each page and when the tab
 * comes back; no polling, so an open tab does not keep a staff session alive by itself.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { fetchNotifications } from '@/lib/notifications';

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
  useEffect(() => {
    // The notifications page reports the count from its own load.
    if (pathname === '/notifications') return;
    let stale = false;
    const load = () =>
      fetchNotifications()
        .then((page) => { if (!stale) setCount(page.unread); })
        // A count that cannot be read is left out; the page itself says what went wrong.
        .catch(() => { if (!stale) setCount(null); });
    const onVisible = () => { if (document.visibilityState === 'visible') void load(); };
    void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => { stale = true; document.removeEventListener('visibilitychange', onVisible); };
  }, [pathname]);
  return { count, set };
}
