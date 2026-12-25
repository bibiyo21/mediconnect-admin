import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Data, type Part } from './contract';

/** The API is told which account each request is meant for (review-6w8 M-1). */
let sent: { method: string; path: string; account: string | null }[];
let reply: () => Response;

async function setup() {
  sent = [];
  reply = () => Response.json({ success: true, data: { id: 'x' } satisfies Part<Data<'/admin/clinics', 'post'>> });
  vi.stubGlobal('document', { cookie: 'XSRF-TOKEN=t' });
  vi.stubGlobal('fetch', async (input: Request | string) => {
    if (typeof input === 'string') return new Response(null, { status: 204 });
    sent.push({ method: input.method, path: new URL(input.url).pathname.replace('/api/v1', ''), account: input.headers.get('X-Account-Id') });
    return reply();
  });
  const lib = await import('@/lib/api');
  const check = { account: vi.fn((): string | null => 'ana'), confirm: vi.fn<(write: boolean) => Promise<void> | undefined>(() => undefined), changed: vi.fn() };
  lib.setSessionCheck(check);
  return { ...lib, check };
}

describe('X-Account-Id', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('is sent on reads, writes and sign-out, not on the check, and left out while unknown', async () => {
    const { api, check } = await setup();
    await api.GET('/auth/me');
    await api.GET('/admin/specialties');
    await api.POST('/admin/clinics', { body: {} as never });
    await api.POST('/auth/logout');
    check.account.mockReturnValue(null);
    await api.GET('/admin/specialties');
    expect(sent.map((s) => s.account)).toEqual([null, 'ana', 'ana', 'ana', null]);
  });

  it('asks before a write and not before sign-out, and sends nothing when the answer is no', async () => {
    const { api, check, notConfirmed } = await setup();
    await api.POST('/auth/logout');
    expect(check.confirm).toHaveBeenLastCalledWith(false, expect.any(AbortSignal));
    check.confirm.mockImplementation(() => Promise.reject(notConfirmed()));
    await expect(api.POST('/admin/clinics', { body: {} as never })).rejects.toThrow('nothing was sent');
    expect(check.confirm).toHaveBeenLastCalledWith(true, expect.any(AbortSignal));
    expect(sent).toHaveLength(1);
  });

  it('treats 409 ACCOUNT_CHANGED as "another account is signed in", before any screen sees it', async () => {
    const { api, check, userMessage, SignInChanged } = await setup();
    reply = () => Response.json({ success: false, code: 'ACCOUNT_CHANGED', message: 'Another account.' }, { status: 409 });
    const error = await api.POST('/admin/clinics', { body: {} as never }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SignInChanged);
    expect(check.changed).toHaveBeenCalledOnce();
    expect(userMessage(error)).toBe('Who is signed in changed, so this was stopped.');
  });

  it('leaves another 409 to the screen', async () => {
    const { api, check } = await setup();
    reply = () => Response.json({ success: false, code: 'CONFLICT', message: 'Changed.' }, { status: 409 });
    expect((await api.POST('/admin/clinics', { body: {} as never })).response.status).toBe(409);
    expect(check.changed).not.toHaveBeenCalled();
  });

  it('keeps an earlier unanswered attempt when its retry never left', async () => {
    const { notConfirmed } = await setup();
    const { attemptAfterFailure } = await import('@/lib/useGuardedWrite');
    const attempt = { kind: 'k', key: 'k1', body: {} };
    expect(attemptAfterFailure(attempt, true, true, notConfirmed())).toBe(attempt);
    expect(attemptAfterFailure(attempt, false, true, notConfirmed())).toBeNull();
  });
});
