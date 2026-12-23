'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Notice, PageHeader, StateMessage } from '@/components/ui';
import { useUnread } from '@/components/unread';
import { ApiError, formatDateTime, userMessage } from '@/lib/api';
import { fetchNotifications, markAllRead, markRead, type Notification } from '@/lib/notifications';
import { useSession } from '@/lib/session';

type State = { items: Notification[]; next: string | null; loading: boolean; error: string | null; loaded: boolean };

type Request = { cursor?: string; /** Page 1 again, keeping the older pages already open. */ top?: boolean };

/** GET /notifications: your own only, newest first. */
export default function NotificationsPage() {
  const { refresh } = useSession();
  const { count, set: setCount } = useUnread();
  const [state, setState] = useState<State>({ items: [], next: null, loading: true, error: null, loaded: false });
  const [marking, setMarking] = useState<ReadonlySet<string>>(new Set());
  const [markError, setMarkError] = useState<string | null>(null);
  const [markingAll, setMarkingAll] = useState(false);
  const turn = useRef(0);
  const pages = useRef(0);
  const loading = useRef(false);
  const last = useRef<Request>({});
  const shown = useRef<Notification[]>([]);
  const inFlight = useRef(new Set<string>());
  // Answers to marks made together can arrive in either order: the smallest count is the latest.
  const lowest = useRef(Infinity);
  const focusNext = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const focusNotice = (id: string) => list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();

  const load = useCallback(async (request: Request = {}) => {
    const mine = ++turn.current;
    const { cursor, top } = request;
    last.current = request;
    loading.current = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const page = await fetchNotifications(cursor);
      if (mine !== turn.current) return;
      loading.current = false;
      const items = page.items;
      const old = shown.current;
      // Without an overlap there may be a gap between page 1 and what is open: start again from page 1.
      const keep = Boolean(top) && items.some((n) => old.some((o) => o.id === n.id));
      pages.current = cursor ? pages.current + 1 : keep ? pages.current : 1;
      // A notice that arrived between two pages shifts the list; the same one is never shown twice.
      const added = cursor ? items.filter((n) => !old.some((o) => o.id === n.id)) : [];
      shown.current = cursor ? [...old, ...added] : keep ? [...items, ...old.filter((o) => !items.some((n) => n.id === o.id))] : items;
      // "Show more" goes away after the last page: the keyboard moves to what it loaded.
      if (cursor && !page.next) focusNext.current = added[0]?.id ?? null;
      const next = shown.current;
      setState((s) => ({ items: next, next: keep ? s.next : page.next, loading: false, error: null, loaded: true }));
      setCount(page.unread);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine !== turn.current) return;
      loading.current = false;
      setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh, setCount]);

  useEffect(() => {
    void load();
    // Back online or back to the tab: ask again, but never throw away pages the person has opened.
    const again = () => { if (document.visibilityState === 'visible' && !loading.current) void load({ top: pages.current > 1 }); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  useEffect(() => {
    if (!focusNext.current) return;
    focusNotice(focusNext.current);
    focusNext.current = null;
  }, [state.items]);

  const change = (update: (items: Notification[]) => Notification[]) => {
    shown.current = update(shown.current);
    const items = shown.current;
    setState((s) => ({ ...s, items }));
  };

  const failedMark = (error: unknown) => {
    // 404: not this account's notice any more, so find out who is signed in now.
    if (error instanceof ApiError && (error.status === 401 || error.status === 404)) void refresh();
    setMarkError(userMessage(error));
  };

  const read = async (id: string) => {
    if (inFlight.current.size === 0) lowest.current = Infinity;
    inFlight.current.add(id);
    setMarking(new Set(inFlight.current));
    setMarkError(null);
    try {
      const { item, unread } = await markRead(id);
      change((items) => items.map((n) => (n.id === id ? { ...n, read_at: item.read_at } : n)));
      if (unread !== null) setCount((lowest.current = Math.min(lowest.current, unread)));
      // A list asked for before this mark would show the notice unread again: ask once more instead.
      if (loading.current) void load(last.current);
      // The button goes away: keep the keyboard on the notice it belonged to.
      focusNotice(id);
    } catch (error) {
      failedMark(error);
    } finally {
      inFlight.current.delete(id);
      setMarking(new Set(inFlight.current));
    }
  };

  // Up to the newest notice on screen: one that arrived since stays unread.
  const readAll = async () => {
    const newest = shown.current[0]?.id;
    if (!newest) return;
    // Only what is on screen now is shown as read: a notice loaded while this runs may be newer than `newest`.
    const onScreen = new Set(shown.current.map((n) => n.id));
    setMarkingAll(true);
    setMarkError(null);
    try {
      const unread = await markAllRead(newest);
      const at = new Date().toISOString();
      change((items) => items.map((n) => (onScreen.has(n.id) ? { ...n, read_at: n.read_at ?? at } : n)));
      lowest.current = unread;
      setCount(unread);
      // Something newer is unread: fetch it, so it can be seen.
      if (loading.current) void load(last.current);
      else if (unread > 0) void load({ top: pages.current > 1 });
      list.current?.querySelector<HTMLElement>('[data-id]')?.focus();
    } catch (error) {
      failedMark(error);
      // 422: that notice is gone, so the list on screen is out of date.
      if (error instanceof ApiError && error.status === 422) void load();
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <>
      <PageHeader title="Notifications" />
      {count !== null && state.loaded ? <p role="status" className="muted">{count === 0 ? 'No unread notifications.' : `${count} unread.`}</p> : null}
      {count && state.items.length ? <span><Button variant="secondary" loading={markingAll} onClick={() => void readAll()}>Mark all as read</Button></span> : null}
      {state.loading && !state.loaded ? <StateMessage state="loading" message="Loading notifications" /> : null}
      {state.error ? <StateMessage state="error" message={state.error} onRetry={() => void load(last.current)} /> : null}
      {markError ? <Notice tone="error">{markError}</Notice> : null}
      {state.loaded && !state.error && state.items.length === 0 ? <StateMessage state="empty" message="You have no notifications." /> : null}
      <div className="stack" ref={list}>
        {state.items.map((n) => (
          <div key={n.id} data-id={n.id} tabIndex={-1}>
            <Card title={n.title}>
              {n.read_at ? null : <span><Badge tone="info">Unread</Badge></span>}
              <p>{n.body}</p>
              <p className="muted small">{formatDateTime(n.created_at)} (Manila)</p>
              {n.type === 'payments.refund_review' && n.data.refund_id ? (
                <p><Link href={`/refunds?view=needs_review&refund=${encodeURIComponent(n.data.refund_id)}`} aria-label={`Open the refund: ${n.title}, ${formatDateTime(n.created_at)}`}>Open the refund</Link></p>
              ) : null}
              {n.read_at ? null : (
                <div className="row-actions">
                  <Button variant="secondary" loading={marking.has(n.id)} onClick={() => void read(n.id)} aria-label={`Mark as read: ${n.title}, ${formatDateTime(n.created_at)}`}>Mark as read</Button>
                </div>
              )}
            </Card>
          </div>
        ))}
      </div>
      {state.next && !state.error ? <span><Button variant="secondary" loading={state.loading} onClick={() => void load({ cursor: state.next ?? undefined })}>Show more</Button></span> : null}
    </>
  );
}
