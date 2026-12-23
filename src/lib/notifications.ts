/**
 * The signed-in person's own inbox. Title and body are the server's generic text (CLAUDE.md §18.3) and are
 * shown as they come. Held in component state only: nothing is stored in the browser.
 *
 * Only the refund review notice links anywhere: approval notices are generic (the Approvals page lists them), and visit and
 * payout notices are about the person's own visits or earnings, which are not console screens.
 */
import type { components } from '@mediconnect/api-client';
import { api, prepareWrites, unwrap } from './api';

export type Notification = components['schemas']['NotificationResource'];
export type NotificationPage = { items: Notification[]; next: string | null; /** Null: the server did not say, which is not the same as none. */ unread: number | null };

type Meta = { next_cursor?: string | null; unread_count?: number };
const metaOf = (body: unknown) => (body as { meta?: Meta } | undefined)?.meta;

/** A list that hangs is given up, so the page can offer a retry. */
export const REQUEST_TIMEOUT_MS = 10_000;

export async function fetchNotifications(cursor?: string, signal: AbortSignal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)): Promise<NotificationPage> {
  const result = await api.GET('/notifications', { params: { query: { cursor } }, signal });
  const items = unwrap(result) as Notification[];
  const meta = metaOf(result.data);
  return { items, next: meta?.next_cursor ?? null, unread: meta?.unread_count ?? null };
}

export async function fetchUnreadCount(signal: AbortSignal): Promise<number> {
  return (unwrap(await api.GET('/notifications/unread-count', { signal })) as { unread_count: number }).unread_count;
}

export async function markRead(id: string): Promise<{ item: Notification; unread: number | null }> {
  await prepareWrites();
  const result = await api.POST('/notifications/{notificationId}/read', { params: { path: { notificationId: id } } });
  return { item: unwrap(result) as Notification, unread: metaOf(result.data)?.unread_count ?? null };
}

/** Marks `upToId` and every older notification read; answers with how many newer ones are still unread. */
export async function markAllRead(upToId: string): Promise<number> {
  await prepareWrites();
  return (unwrap(await api.POST('/notifications/read-all', { body: { up_to_id: upToId } })) as { unread_count: number }).unread_count;
}
