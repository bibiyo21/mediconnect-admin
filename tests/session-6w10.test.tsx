// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anAccount, type Data } from './contract';

/** review-6w10, console: the real session provider, API client and screens over a fake server. Synthetic data only. */
type Reply = [number, unknown] | 'network';
const ok = <T = never,>(data: NoInfer<T>): Reply => [200, { success: true, data, meta: {} }];
const refuse = (status: number, code = 'SERVER_ERROR', errors = {}): Reply => [status, { success: false, message: 'Refused.', errors, code }];
const DOWN = refuse(500);
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));
const MFA = refuse(401, 'MFA_REQUIRED');
const OUT = refuse(401, 'UNAUTHENTICATED');

let routes: Record<string, Reply | (() => Promise<Reply>)>;
let calls: string[];
let csrf: () => Promise<void>;
const router = { replace: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

async function setup(page: 'mfa' | 'password') {
  vi.resetModules();
  const lib = await import('@/lib/session');
  const api = await import('@/lib/api');
  const Page = (await (page === 'mfa' ? import('@/app/mfa/setup/page') : import('@/app/(console)/account/password/page'))).default;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(<lib.SessionProvider><Page /></lib.SessionProvider>); await tick(); });
  // The router is mocked, so leaving the page is done here: the provider stays, the page goes.
  const leavePage = () => act_(() => view.rerender(<lib.SessionProvider>{null}</lib.SessionProvider>));
  if (page === 'mfa') await showKey();
  return { ...lib, ...api, leavePage };
}

const tick = () => new Promise((r) => setTimeout(r, 30));
const act_ = (run: () => unknown) => act(async () => { run(); await tick(); });
const otherWindow = async () => {
  const other = new BroadcastChannel('mediconnect-session');
  await act(async () => { other.postMessage('changed'); await tick(); });
  other.close();
};
const comeBack = () => act_(() => window.dispatchEvent(new Event('focus')));
const codes = () => screen.queryByRole('list', { name: 'Recovery codes' });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => act_(() => fireEvent.click(screen.getByRole('button', { name })));

beforeEach(() => {
  calls = [];
  csrf = async () => {};
  routes = {
    'GET /auth/me': MFA,
    'POST /auth/mfa/totp/setup': ok<Data<'/auth/mfa/totp/setup', 'post'>>({ secret: 'ABCDEFGH', otpauth_uri: 'otpauth://totp/x' }),
    'POST /auth/mfa/totp/confirm': () => { routes['GET /auth/me'] = me('ana'); return Promise.resolve(ok<Data<'/auth/mfa/totp/confirm', 'post'>>({ recovery_codes: ['A1B2-C3D4'] })); },
    'POST /auth/logout': ok<Data<'/auth/logout', 'post'>>({}),
  };
  document.cookie = 'XSRF-TOKEN=t';
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  vi.stubGlobal('Request', class { url: string; method: string; headers: Headers; signal: AbortSignal; constructor(url: string, init: RequestInit = {}) { this.url = url; this.method = init.method ?? 'GET'; this.headers = new Headers(init.headers); this.signal = init.signal ?? new AbortController().signal; } clone() { return this; } });
  vi.stubGlobal('fetch', async (input: { url: string; method: string } | string) => {
    if (typeof input === 'string') {
      await csrf();
      return new Response(null, { status: 204 });
    }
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

/** The setup key is asked for with the current password (6P-4). */
async function showKey() {
  type('Current password', 'synthetic-pass-1');
  await press('Show setup key');
}

const showCodes = async () => {
  type('6-digit code', '123456');
  await press('Confirm');
  expect(codes()).not.toBeNull();
};
const LOST = /Recovery codes were closed before anyone confirmed/;

describe('recovery codes and another person (m-2)', () => {
  it('takes the codes away when a focus check finds somebody else, and says how to get new ones', async () => {
    await setup('mfa');
    await showCodes();
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    expect(codes()).toBeNull();
    expect(screen.getByText(LOST)).toBeTruthy();
    expect(screen.getByText(/ask a Super Admin to reset/)).toBeTruthy();
  });

  it('also for somebody who still has to set up two-step sign-in', async () => {
    await setup('mfa');
    await showCodes();
    routes['GET /auth/me'] = MFA;
    await comeBack();
    expect(codes()).toBeNull();
  });

  it('keeps them for the same person after a change message', async () => {
    await setup('mfa');
    await showCodes();
    await otherWindow();
    expect(codes()).not.toBeNull();
    expect(screen.queryByText(LOST)).toBeNull();
  });

  it('says they were lost when the person signed out in another window', async () => {
    await setup('mfa');
    await showCodes();
    routes['GET /auth/me'] = OUT;
    await otherWindow();
    expect(codes()).toBeNull();
    expect(screen.getByText(LOST)).toBeTruthy();
  });

  it('when the check after them failed, drops them rather than guess whose session answers later', async () => {
    await setup('mfa');
    routes['POST /auth/mfa/totp/confirm'] = () => { routes['GET /auth/me'] = DOWN; return Promise.resolve(ok<Data<'/auth/mfa/totp/confirm', 'post'>>({ recovery_codes: ['A1B2-C3D4'] })); };
    await showCodes();
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    expect(codes()).toBeNull();
    expect(screen.getByText(LOST)).toBeTruthy();
  });

  it('says nothing once they were saved', async () => {
    const { leavePage } = await setup('mfa');
    await showCodes();
    await press('I have saved them, continue');
    await leavePage();
    expect(screen.queryByText(LOST)).toBeNull();
  });

  it('says they were lost when the page is left without saving them', async () => {
    const { leavePage } = await setup('mfa');
    await showCodes();
    await leavePage();
    expect(screen.getByText(LOST)).toBeTruthy();
  });

  it('takes the setup key with them: the next person gets their own', async () => {
    await setup('mfa');
    await showCodes();
    routes['POST /auth/mfa/totp/setup'] = ok<Data<'/auth/mfa/totp/setup', 'post'>>({ secret: 'ZZZZYYYY', otpauth_uri: 'otpauth://totp/y' });
    routes['GET /auth/me'] = MFA;
    await comeBack();
    expect(screen.queryByLabelText('Setup key')).toBeNull();
    await showKey();
    expect(screen.getByLabelText('Setup key').textContent).toBe('ZZZZ YYYY');
  });
});

describe('a save dropped by the session check (m-3)', () => {
  const fill = () => {
    type('Current password', 'synthetic-pass-1');
    type('New password', 'synthetic-pass-2');
    type('Confirm new password', 'synthetic-pass-2');
  };
  const submit = () => act_(() => fireEvent.click(screen.getByRole('button', { name: 'Change password' })));

  it('says so when the save waited for a focus check that finds somebody else', async () => {
    let answer!: (reply: Reply) => void;
    routes['GET /auth/me'] = me('ana');
    const { MOVED_ACCOUNT } = await setup('password');
    fill();
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await comeBack();
    await submit();
    await act_(() => answer(me('ben')));
    expect(calls).not.toContain('POST /auth/change-password');
    expect(screen.getByText(MOVED_ACCOUNT)).toBeTruthy();
    routes['GET /auth/me'] = OUT;
    await comeBack();
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });

  it('says so when the check answers during the CSRF request', async () => {
    let answer!: (reply: Reply) => void;
    let cookie!: () => void;
    routes['GET /auth/me'] = me('ana');
    const { MOVED_ACCOUNT } = await setup('password');
    fill();
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    csrf = () => new Promise<void>((resolve) => { cookie = resolve; });
    await comeBack();
    await submit();
    await act_(() => answer(me('ben')));
    await act_(() => cookie());
    expect(calls).not.toContain('POST /auth/change-password');
    expect(screen.getByText(MOVED_ACCOUNT)).toBeTruthy();
  });
});

describe('rules that had no test (m-5, n-5)', () => {
  it('forgets a held save once the same person is confirmed', async () => {
    let answer!: (reply: Reply) => void;
    routes['GET /auth/me'] = me('ana');
    routes['POST /auth/change-password'] = ok<Data<'/auth/change-password', 'post'>>({});
    const { MOVED_ACCOUNT } = await setup('password');
    type('Current password', 'synthetic-pass-1');
    type('New password', 'synthetic-pass-2');
    type('Confirm new password', 'synthetic-pass-2');
    routes['GET /auth/me'] = () => new Promise<Reply>((resolve) => { answer = resolve; });
    await comeBack();
    await press('Change password');
    await act_(() => answer(me('ana')));
    expect(calls).toContain('POST /auth/change-password');
    routes['GET /auth/me'] = me('ben');
    await comeBack();
    expect(screen.queryByText(MOVED_ACCOUNT)).toBeNull();
  });

  const save = async (reply: Reply) => {
    routes['GET /auth/me'] = me('ana');
    routes['POST /auth/change-password'] = reply;
    const lib = await setup('password');
    type('Current password', 'synthetic-pass-1');
    type('New password', 'synthetic-pass-2');
    type('Confirm new password', 'synthetic-pass-2');
    calls = [];
    await act_(() => fireEvent.click(screen.getByRole('button', { name: 'Change password' })));
    return lib;
  };

  it('treats a 5xx as unknown, and empties the form', async () => {
    await save(DOWN);
    expect(screen.getByText(/It may have been/)).toBeTruthy();
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('');
  });

  it('does not call it unknown when nothing was sent', async () => {
    routes['GET /auth/me'] = me('ana');
    await setup('password');
    csrf = () => Promise.reject(new TypeError('offline'));
    type('Current password', 'synthetic-pass-1');
    type('New password', 'synthetic-pass-2');
    type('Confirm new password', 'synthetic-pass-2');
    await press('Change password');
    expect(screen.queryByText(/It may have been/)).toBeNull();
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('synthetic-pass-1');
  });

  it('asks who is signed in after a 401, with a time limit on the change', async () => {
    const limit = vi.spyOn(AbortSignal, 'timeout');
    await save(OUT);
    expect(calls).toContain('GET /auth/me');
    expect(limit).toHaveBeenCalledWith(10_000);
    limit.mockRestore();
  });

  it('moves the keyboard to the wrong field', async () => {
    await save(refuse(422, 'VALIDATION_ERROR', { current_password: ['The password is incorrect.'] }));
    expect(document.activeElement).toBe(screen.getByLabelText('Current password'));
  });

  it('moves the keyboard to the result', async () => {
    await save(ok<Data<'/auth/change-password', 'post'>>({}));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain('Your password was changed.');
  });
});
