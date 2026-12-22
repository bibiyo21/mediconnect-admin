import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = number | 'offline';

/** Answers each path from its own queue and records what was asked. */
async function setup(logout: Answer[], csrf: Answer[] = []) {
  const calls: { path: string; token: string | null }[] = [];
  let tokens = 0;
  const cookies = { cookie: '' };
  vi.stubGlobal('document', cookies);
  vi.stubGlobal('fetch', async (input: Request | string) => {
    const request = typeof input === 'string' ? new Request(input) : input;
    const path = new URL(request.url).pathname;
    calls.push({ path, token: request.headers.get('X-XSRF-TOKEN') });
    const isCsrf = path === '/sanctum/csrf-cookie';
    const answer = (isCsrf ? csrf : logout).shift() ?? 200;
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    if (isCsrf && answer === 200) cookies.cookie = `XSRF-TOKEN=t${++tokens}`;
    return new Response(JSON.stringify({ success: answer === 200, data: {}, errors: {}, code: 'X', message: 'm' }), { status: answer, headers: { 'Content-Type': 'application/json' } });
  });
  const { endSession } = await import('@/lib/api');
  return { endSession, calls, posts: () => calls.filter((c) => c.path.endsWith('/auth/logout')) };
}

describe('endSession', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('resolves on success, sending the CSRF token', async () => {
    const { endSession, posts } = await setup([200]);
    await expect(endSession()).resolves.toBeUndefined();
    expect(posts()).toEqual([{ path: '/api/v1/auth/logout', token: 't1' }]);
  });

  it('resolves on 401: there is no session left', async () => {
    const { endSession } = await setup([401]);
    await expect(endSession()).resolves.toBeUndefined();
  });

  it.each([403, 429, 500, 503])('rejects on %i', async (status) => {
    const { endSession } = await setup([status]);
    await expect(endSession()).rejects.toMatchObject({ status });
  });

  it('rejects when the network is down', async () => {
    const { endSession } = await setup(['offline']);
    await expect(endSession()).rejects.toThrow('Failed to fetch');
  });

  it.each<Answer>([500, 'offline'])('rejects and sends no logout when the CSRF step fails (%s)', async (answer) => {
    const { endSession, posts } = await setup([], [answer]);
    await expect(endSession()).rejects.toThrow();
    expect(posts()).toHaveLength(0);
  });

  it('refreshes the CSRF token once after a 419 and retries', async () => {
    const { endSession, posts } = await setup([419, 200]);
    await expect(endSession()).resolves.toBeUndefined();
    expect(posts().map((c) => c.token)).toEqual(['t1', 't2']);
  });

  it('counts a 401 after the 419 retry as signed out', async () => {
    const { endSession } = await setup([419, 401]);
    await expect(endSession()).resolves.toBeUndefined();
  });

  it('gives up after a second 419', async () => {
    const { endSession, posts } = await setup([419, 419, 200]);
    await expect(endSession()).rejects.toMatchObject({ status: 419 });
    expect(posts()).toHaveLength(2);
  });

  it('a 401 from the CSRF step is not a sign-out: no logout was sent', async () => {
    const { endSession, posts } = await setup([200], [401]);
    await expect(endSession()).rejects.toMatchObject({ status: 401 });
    expect(posts()).toEqual([]);
  });

  it.each(['CSRF step', 'logout'])('gives up on a %s that never answers', async (step) => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
    vi.stubGlobal('document', { cookie: '' });
    vi.stubGlobal('fetch', (input: Request | string, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (step === 'logout' && url.includes('csrf-cookie')) return Promise.resolve(new Response(null, { status: 204 }));
      const signal = init?.signal ?? (typeof input === 'string' ? null : input.signal);
      return new Promise((_, reject) => {
        if (signal?.aborted) reject(signal.reason);
        signal?.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const { endSession } = await import('@/lib/api');
    await expect(endSession()).rejects.toMatchObject({ name: 'TimeoutError' });
    vi.restoreAllMocks();
  }, 2_000);
});
