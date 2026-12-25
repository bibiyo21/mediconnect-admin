// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anAccount, type Data } from './contract';

/** review-6w9, console: the real session provider and API client over a fake server. Synthetic data only. */
type Reply = [number, unknown] | 'network';
const ok = <T = never,>(data: NoInfer<T>): Reply => [200, { success: true, data, meta: {} }];
const refuse = (status: number, code = 'SERVER_ERROR'): Reply => [status, { success: false, message: 'Refused.', errors: {}, code }];
const DOWN = refuse(500);
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));
const MFA = refuse(401, 'MFA_REQUIRED');

let routes: Record<string, Reply | (() => Promise<Reply>)>;
let calls: string[];

async function setup() {
  vi.resetModules();
  const { SessionProvider, useSession, MOVED_ACCOUNT } = await import('@/lib/session');
  const lib = await import('@/lib/api');
  let session!: ReturnType<typeof useSession>;
  /** A page that keys nothing by account, so only the provider's own rebuild can drop its state. */
  function Page() {
    session = useSession();
    const [typed, setTyped] = useState('');
    return <><p>{session.status}</p><input aria-label="Field" value={typed} onChange={(e) => setTyped(e.target.value)} /></>;
  }
  const mount = () => act(async () => { render(<SessionProvider><Page /></SessionProvider>); await tick(); });
  return { ...lib, SessionProvider, Page, mount, MOVED_ACCOUNT, session: () => session };
}

const tick = () => new Promise((r) => setTimeout(r, 30));
const otherWindow = async () => {
  const other = new BroadcastChannel('mediconnect-session');
  await act(async () => { other.postMessage('changed'); await tick(); });
  other.close();
};
const field = () => screen.getByLabelText('Field') as HTMLInputElement;
const type = () => fireEvent.change(field(), { target: { value: 'typed by Ana' } });
const covered = () => screen.queryByText('Checking your sign-in') !== null;

beforeEach(() => {
  calls = [];
  routes = { 'GET /auth/me': me('ana'), 'POST /auth/logout': ok<Data<'/auth/logout', 'post'>>({}), 'GET /admin/specialties': ok<Data<'/admin/specialties'>>([]) };
  document.cookie = 'XSRF-TOKEN=t';
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  // openapi-fetch builds a Request, which needs an absolute address and Node's AbortSignal.
  vi.stubGlobal('Request', class { url: string; method: string; headers: Headers; signal: AbortSignal; constructor(url: string, init: RequestInit = {}) { this.url = url; this.method = init.method ?? 'GET'; this.headers = new Headers(init.headers); this.signal = init.signal ?? new AbortController().signal; } });
  vi.stubGlobal('fetch', async (input: { url: string; method: string } | string) => {
    if (typeof input === 'string') return new Response(null, { status: 204 });
    const route = `${input.method} ${new URL(input.url).pathname.replace('/api/v1', '')}`;
    calls.push(route);
    const found = routes[route] ?? refuse(404);
    const reply = typeof found === 'function' ? await found() : found;
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('two-step set-up and "somebody else signed in" (m-1)', () => {
  it('covers and builds the set-up page again on every change message', async () => {
    routes['GET /auth/me'] = MFA;
    const { mount } = await setup();
    await mount();
    type();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    expect(covered()).toBe(true);
    routes['GET /auth/me'] = MFA;
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); await tick(); });
    expect(covered()).toBe(false);
    expect(field().value).toBe('');
  });
});

describe('an account id that must not go missing (m-2)', () => {
  it('covers when the server says the account changed before React has caught up', async () => {
    let answer!: (reply: Reply) => void;
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    routes['GET /admin/specialties'] = refuse(409, 'ACCOUNT_CHANGED');
    const { mount, api } = await setup();
    await mount();
    await act(async () => {
      answer(me('ana'));
      routes['GET /auth/me'] = DOWN;
      await tick();
      await api.GET('/admin/specialties').catch(() => {});
      await tick();
    });
    expect(covered()).toBe(true);
  });

  it('holds a write until the check when signed in but the account is not known', async () => {
    const { mount, session, api } = await setup();
    await mount();
    calls = [];
    await act(async () => { session().announce(); await api.POST('/admin/clinics', { body: {} as never }).catch(() => {}); });
    expect(calls[0]).toBe('GET /auth/me');
  });
});

describe('waiting behind the cover (m-3)', () => {
  it('ends a read at its own time limit', async () => {
    const { mount, api } = await setup();
    await mount();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    const controller = new AbortController();
    const read = api.GET('/admin/specialties', { signal: controller.signal }).then(() => 'sent', (e: Error) => e.name);
    controller.abort(new DOMException('too slow', 'TimeoutError'));
    expect(await Promise.race([read, tick().then(() => 'waiting')])).toBe('TimeoutError');
  });
});

describe('a save turned away because somebody else is signed in (m-4)', () => {
  it('says once that it was not carried out, and nothing after a mere message', async () => {
    const { mount, api, MOVED_ACCOUNT } = await setup();
    await mount();
    routes['GET /auth/me'] = me('ben');
    await otherWindow();
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
    routes['POST /admin/clinics'] = refuse(409, 'ACCOUNT_CHANGED');
    routes['GET /auth/me'] = me('cora');
    await act(async () => { await api.POST('/admin/clinics', { body: {} as never }).catch(() => {}); await tick(); });
    expect(screen.getByText(MOVED_ACCOUNT)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });
});

describe('the keyboard after the cover (n-1)', () => {
  it('returns to the field for the same person', async () => {
    const { mount, session } = await setup();
    await mount();
    field().focus();
    routes['GET /auth/me'] = DOWN;
    await otherWindow();
    field().blur();
    routes['GET /auth/me'] = me('ana');
    await act(async () => { await session().refresh(); });
    expect(document.activeElement).toBe(field());
  });
});

describe('the unread count (backend b223883)', () => {
  it('is read from its own address', async () => {
    await setup();
    routes['GET /notifications/unread-count'] = ok<Data<'/notifications/unread-count'>>({ unread_count: 3 });
    const { fetchUnreadCount } = await import('@/lib/notifications');
    expect(await fetchUnreadCount(new AbortController().signal)).toBe(3);
  });
});

describe('changing the password in the console', () => {
  const submit = async (confirmation = 'synthetic-pass-2') => {
    const { SessionProvider } = await setup();
    const { default: ChangePassword } = await import('@/app/(console)/account/password/page');
    await act(async () => { render(<SessionProvider><ChangePassword /></SessionProvider>); await tick(); });
    fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'synthetic-pass-1' } });
    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'synthetic-pass-2' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: confirmation } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Change password' })); await tick(); });
  };

  it('says the other devices were signed out', async () => {
    routes['POST /auth/change-password'] = ok<Data<'/auth/change-password', 'post'>>({});
    await submit();
    expect(screen.getByText('Your password was changed. Your other devices were signed out.')).toBeTruthy();
  });

  it('sends nothing when the new passwords differ', async () => {
    await submit('synthetic-pass-3');
    expect(screen.getByText('The passwords do not match.')).toBeTruthy();
    expect(calls).not.toContain('POST /auth/change-password');
  });

  it('after a lost answer empties the form and says it may have been changed', async () => {
    routes['POST /auth/change-password'] = 'network';
    await submit();
    expect(screen.getByText(/It may have been\./)).toBeTruthy();
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('');
  });
});
