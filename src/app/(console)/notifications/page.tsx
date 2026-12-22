'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card, Notice, PageHeader, StateMessage } from '@/components/ui';
import { useUnread } from '@/components/unread';
import { ApiError, formatDateTime, userMessage } from '@/lib/api';
import { fetchNotifications, markRead, type Notification } from '@/lib/notifications';
import { useSession } from '@/lib/session';

type State = { items: Notification[]; next: string | null; loading: boolean; error: string | null; loaded: boolean };

/** GET /notifications: your own only, newest first. There is no "mark all as read" here yet. */
export default function NotificationsPage() {
  const { refresh } = useSession();
  const { count, set: setCount } = useUnread();
  const [state, setState] = useState<State>({ items: [], next: null, loading: true, error: null, loaded: false });
  const [marking, setMarking] = useState<string | null>(null);
  const [markError, setMarkError] = useState<string | null>(null);
  const turn = useRef(0);
  const pages = useRef(0);
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(async (cursor?: string) => {
    const mine = ++turn.current;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const page = await fetchNotifications(cursor);
      if (mine !== turn.current) return;
      pages.current = cursor ? pages.current + 1 : 1;
      // A notice that arrived between two pages shifts the list; the same one is never shown twice.
      setState((s) => ({ items: cursor ? [...s.items, ...page.items.filter((n) => !s.items.some((o) => o.id === n.id))] : page.items, next: page.next, loading: false, error: null, loaded: true }));
      setCount(page.unread);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      if (mine === turn.current) setState((s) => ({ ...s, loading: false, error: userMessage(error) }));
    }
  }, [refresh, setCount]);

  useEffect(() => {
    void load();
    // Back online or back to the tab: ask again, but never throw away pages the person has opened.
    const again = () => { if (document.visibilityState === 'visible' && pages.current <= 1) void load(); };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [load]);

  const read = async (id: string) => {
    setMarking(id);
    setMarkError(null);
    try {
      const done = await markRead(id);
      setState((s) => ({ ...s, items: s.items.map((n) => (n.id === id ? { ...n, read_at: done.read_at } : n)) }));
      if (count !== null) setCount(Math.max(0, count - 1));
      // The button goes away: keep the keyboard on the notice it belonged to.
      list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) void refresh();
      setMarkError(userMessage(error));
    } finally {
      setMarking(null);
    }
  };

  return (
    <>
      <PageHeader title="Notifications" description={count === null || !state.loaded ? undefined : count === 0 ? 'No unread notifications.' : `${count} unread.`} />
      {state.loading && !state.loaded ? <StateMessage state="loading" message="Loading notifications" /> : null}
      {state.error ? <StateMessage state="error" message={state.error} onRetry={() => void load(state.items.length ? (state.next ?? undefined) : undefined)} /> : null}
      {markError ? <Notice tone="error">{markError}</Notice> : null}
      {state.loaded && !state.error && state.items.length === 0 ? <StateMessage state="empty" message="You have no notifications." /> : null}
      <div className="stack" ref={list}>
        {state.items.map((n) => (
          <div key={n.id} data-id={n.id} tabIndex={-1}>
            <Card title={n.title}>
              {n.read_at ? null : <span><Badge tone="info">Unread</Badge></span>}
              <p>{n.body}</p>
              <p className="muted small">{formatDateTime(n.created_at)} (Manila)</p>
              {n.read_at ? null : (
                <div className="row-actions">
                  <Button variant="secondary" loading={marking === n.id} onClick={() => void read(n.id)} aria-label={`Mark as read: ${n.title}`}>Mark as read</Button>
                </div>
              )}
            </Card>
          </div>
        ))}
      </div>
      {state.next && !state.error ? <span><Button variant="secondary" loading={state.loading} onClick={() => void load(state.next ?? undefined)}>Show more</Button></span> : null}
    </>
  );
}
