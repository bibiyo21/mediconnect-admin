import { describe, expect, it, vi } from 'vitest';
import { fetchNotifications, markRead } from '@/lib/notifications';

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
    expect(api.GET).toHaveBeenLastCalledWith('/notifications', { params: { query: { cursor: 'c2' } } });
  });

  it('marks one', async () => {
    api.POST.mockResolvedValueOnce(reply({ id: 'n1', read_at: '2026-12-22T00:00:00Z' }));
    expect((await markRead('n1')).read_at).toBe('2026-12-22T00:00:00Z');
    expect(api.POST).toHaveBeenCalledWith('/notifications/{notificationId}/read', { params: { path: { notificationId: 'n1' } } });
  });
});
