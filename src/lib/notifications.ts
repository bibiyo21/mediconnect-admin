/**
 * The signed-in person's own inbox. Title and body are the server's generic text (CLAUDE.md §18.3) and are
 * shown as they come. Held in component state only: nothing is stored in the browser.
 *
 * No notice links anywhere yet: the console has no screen for a role grant, and visit and payout notices
 * are about the person's own visits or earnings, which are not console screens.
 */
import type { components } from '@mediconnect/api-client';
import { api, prepareWrites, unwrap } from './api';

export type Notification = components['schemas']['NotificationResource'];
export type NotificationPage = { items: Notification[]; next: string | null; /** Null: the server did not say, which is not the same as none. */ unread: number | null };

export async function fetchNotifications(cursor?: string): Promise<NotificationPage> {
  const result = await api.GET('/notifications', { params: { query: { cursor } } });
  const items = unwrap(result) as Notification[];
  const meta = (result.data as { meta?: { next_cursor?: string | null; unread_count?: number } } | undefined)?.meta;
  return { items, next: meta?.next_cursor ?? null, unread: meta?.unread_count ?? null };
}

export async function markRead(id: string): Promise<Notification> {
  await prepareWrites();
  return unwrap(await api.POST('/notifications/{notificationId}/read', { params: { path: { notificationId: id } } })) as Notification;
}
