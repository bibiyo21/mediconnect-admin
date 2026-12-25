// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anAccount, type Data } from './contract';

/** 6P-4, console: new recovery codes and the password at two-step setup, over a fake server. Synthetic data only. */
type Reply = [number, unknown] | 'network';
const ok = <T = never,>(data: NoInfer<T>): Reply => [200, { success: true, data, meta: {} }];
const refuse = (status: number, code = 'SERVER_ERROR', errors = {}): Reply => [status, { success: false, message: 'Refused.', errors, code }];
const me = (id: string) => ok<Data<'/auth/me'>>(anAccount({ id }));
const WRONG = refuse(422, 'VALIDATION_FAILED', { current_password: ['The password is incorrect.'] });

let routes: Record<string, Reply | Reply[]>;
let calls: { route: string; body: unknown }[];
let bodies: Map<string, string>;
const router = { replace: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/' }));

const tick = () => new Promise((r) => setTimeout(r, 30));
const act_ = (run: () => unknown) => act(async () => { run(); await tick(); });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => act_(() => fireEvent.click(screen.getByRole('button', { name })));
const codes = () => screen.queryByRole('list', { name: 'Recovery codes' });

async function setup(page: 'mfa' | 'codes') {
  vi.resetModules();
  const lib = await import('@/lib/session');
  const { StepUpProvider } = await import('@/components/StepUp');
  const Page = (await (page === 'mfa' ? import('@/app/mfa/setup/page') : import('@/app/(console)/account/recovery-codes/page'))).default;
  const tree = (child: React.ReactNode) => <lib.SessionProvider><StepUpProvider>{child}</StepUpProvider></lib.SessionProvider>;
  let view!: ReturnType<typeof render>;
  await act(async () => { view = render(tree(<Page />)); await tick(); });
  return { ...lib, leavePage: () => act_(() => view.rerender(tree(null))) };
}

beforeEach(() => {
  calls = [];
  bodies = new Map();
  routes = { 'GET /auth/me': me('ana') };
  document.cookie = 'XSRF-TOKEN=t';
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  const Real = Request;
  vi.stubGlobal('Request', class extends Real {
    constructor(url: string, init: RequestInit = {}) {
      super(url, { ...init, signal: undefined });
      if (typeof init.body === 'string') bodies.set(`${init.method} ${url}`, init.body);
    }
  });
  vi.stubGlobal('fetch', async (input: Request | string) => {
    if (typeof input === 'string') return new Response(null, { status: 204 });
    const route = `${input.method} ${new URL(input.url).pathname.replace('/api/v1', '')}`;
    const sent = bodies.get(`${input.method} ${input.url}`);
    calls.push({ route, body: sent ? JSON.parse(sent) : undefined });
    const found = routes[route] ?? refuse(404);
    const reply = Array.isArray(found) && Array.isArray(found[0]) ? (found as Reply[]).shift()! : (found as Reply);
    if (reply === 'network') throw new TypeError('offline');
    return Response.json(reply[1], { status: reply[0] });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const make = async () => {
  type('Current password', 'synthetic-pass-1');
  await press('Make new recovery codes');
};
const NEW = ok<Data<'/auth/mfa/recovery-codes', 'post'>>({ recovery_codes: ['NEW1-NEW2'] });
const LOST = /Recovery codes were closed before anyone confirmed/;

describe('new recovery codes', () => {
  const ROUTE = 'POST /auth/mfa/recovery-codes';

  it('sends the password, asks for the step-up and shows the codes until they are saved', async () => {
    routes[ROUTE] = [refuse(401, 'STEP_UP_REQUIRED'), NEW];
    routes['POST /auth/mfa/step-up'] = ok<Data<'/auth/mfa/step-up', 'post'>>({ step_up_expires_at: '2027-01-01T00:10:00Z' });
    const { leavePage } = await setup('codes');
    await make();
    expect(codes()).toBeNull();
    type('6-digit code', '123456');
    await press('Verify');
    expect(codes()?.textContent).toBe('NEW1-NEW2');
    expect(calls.filter((c) => c.route === ROUTE).at(-1)!.body).toEqual({ current_password: 'synthetic-pass-1' });
    await press('I have saved them');
    expect(codes()).toBeNull();
    expect((screen.getByLabelText('Current password') as HTMLInputElement).value).toBe('');
    await leavePage();
    expect(screen.queryByText(LOST)).toBeNull();
  });

  it('says a wrong password at the field and shows nothing', async () => {
    routes[ROUTE] = WRONG;
    await setup('codes');
    await make();
    expect(screen.getByText('The password is incorrect.')).toBeTruthy();
    expect(codes()).toBeNull();
  });

  it('says the old codes may be gone after a lost answer, and sends nothing again by itself', async () => {
    routes[ROUTE] = 'network';
    await setup('codes');
    await make();
    expect(screen.getByText(/Your old codes may no longer work/)).toBeTruthy();
    expect(calls.filter((c) => c.route === ROUTE)).toHaveLength(1);
  });

  it('says they were lost when the page is left without saving them', async () => {
    routes[ROUTE] = NEW;
    const { leavePage } = await setup('codes');
    await make();
    await leavePage();
    expect(screen.getByText(LOST)).toBeTruthy();
  });
});

describe('the current password at two-step setup', () => {
  it('shows no key before the password was accepted', async () => {
    routes = { 'GET /auth/me': refuse(401, 'MFA_REQUIRED'), 'POST /auth/mfa/totp/setup': [WRONG, ok<Data<'/auth/mfa/totp/setup', 'post'>>({ secret: 'ABCDEFGH', otpauth_uri: 'otpauth://totp/x' })] };
    await setup('mfa');
    expect(calls.map((c) => c.route)).not.toContain('POST /auth/mfa/totp/setup');
    type('Current password', 'wrong-pass-1');
    await press('Show setup key');
    expect(screen.getByText('The password is incorrect.')).toBeTruthy();
    expect(screen.queryByLabelText('Setup key')).toBeNull();
    type('Current password', 'synthetic-pass-1');
    await press('Show setup key');
    expect(screen.getByLabelText('Setup key').textContent).toBe('ABCD EFGH');
    expect(calls.at(-1)!.body).toEqual({ current_password: 'synthetic-pass-1' });
  });
});
