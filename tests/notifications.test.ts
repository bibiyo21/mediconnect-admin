import { describe, expect, it, vi } from 'vitest';
import { fetchNotifications, markAllRead, markRead } from '@/lib/notifications';

const api = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock('@/lib/api', async (original) => ({ ...(await original<typeof import('@/lib/api')>()), api, prepareWrites: async () => {} }));

const reply = (data: unknown, meta?: object) => ({ data: { success: true, data, meta }, response: new Response(null, { status: 200 }) });

describe('notifications', () => {
  it('reads the page, the next cursor and the unread count', async () => {
    api.GET.mockResolvedValueOnce(reply([{ id: 'n1' }], { next_cursor: 'c2', unread_count: 3 }));
    expect(await fetchNotifications()).toEqual({ items: [{ id: 'n1' }], next: 'c2', unread: 3 });
  });

  it('keeps an unsaid unread count apart from none', async () => {
    api.GET.mockResolvedValueOnce(reply([]));
    expect(await fetchNotifications('c2')).toEqual({ items: [], next: null, unread: null });
    expect(api.GET).toHaveBeenLastCalledWith('/notifications', { params: { query: { cursor: 'c2' } }, signal: expect.any(AbortSignal) });
  });

  it('marks one and keeps the server\'s unread count', async () => {
    api.POST.mockResolvedValueOnce(reply({ id: 'n1', read_at: '2026-12-22T00:00:00Z' }, { unread_count: 4 }));
    const done = await markRead('n1');
    expect(done.item.read_at).toBe('2026-12-22T00:00:00Z');
    expect(done.unread).toBe(4);
    expect(api.POST).toHaveBeenCalledWith('/notifications/{notificationId}/read', { params: { path: { notificationId: 'n1' } } });
  });

  it('marks all up to the newest seen', async () => {
    api.POST.mockResolvedValueOnce(reply({ unread_count: 2 }));
    expect(await markAllRead('n9')).toBe(2);
    expect(api.POST).toHaveBeenLastCalledWith('/notifications/read-all', { body: { up_to_id: 'n9' } });
  });
});
