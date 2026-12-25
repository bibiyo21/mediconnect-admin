import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Data, type Part } from './contract';

/** One person's form is never sent as the next person, and a late answer never reaches them (review-6w7 m-6). */
let posts: number;
let release: () => void;

async function setup(holdPath: string) {
  posts = 0;
  vi.stubGlobal('document', { cookie: 'XSRF-TOKEN=t' });
  vi.stubGlobal('fetch', async (input: Request | string) => {
    const url = typeof input === 'string' ? input : input.url;
    if (typeof input !== 'string' && input.method === 'POST') posts += 1;
    if (url.includes(holdPath)) await new Promise<void>((resolve) => { release = resolve; });
    if (url.includes('csrf-cookie')) return new Response(null, { status: 204 });
    return Response.json({ success: true, data: { id: 'new' } satisfies Part<Data<'/admin/clinics', 'post'>> }, { status: 201 });
  });
  return import('@/lib/api');
}

describe('sign-in number', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it('stops a write whose sign-in changed during the CSRF request', async () => {
    const { prepareWrites, startSignIn } = await setup('csrf-cookie');
    const ready = prepareWrites();
    startSignIn();
    release();
    await expect(ready).rejects.toThrow('Who is signed in changed');
  });

  it('refuses an answer that arrives for the sign-in before', async () => {
    const { api, startSignIn } = await setup('/admin/clinics');
    const answer = api.POST('/admin/clinics', { body: {} as never });
    await vi.waitFor(() => expect(posts).toBe(1));
    startSignIn();
    release();
    await expect(answer).rejects.toThrow('Who is signed in changed');
  });

  it('passes an answer through when nothing changed', async () => {
    const { api, prepareWrites, unwrap } = await setup('nothing');
    await prepareWrites();
    expect(unwrap(await api.POST('/admin/clinics', { body: {} as never }))).toEqual({ id: 'new' });
  });
});
