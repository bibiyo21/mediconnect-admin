// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Answer as ResetAnswer } from '@/components/StaffMfaReset';
import type { AdminUser } from '@/lib/api';
import { anAccount, type Data, type Part } from './contract';

/** 6P-5, console: the setup address after a staff reset, and a recent reset on a role request. Synthetic data only. */
let answers: Record<string, unknown>;
let keys: (string | null)[];
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => '/' }));

const tick = () => new Promise((r) => setTimeout(r, 30));
const user = ({ id: 'u9', roles: ['CLINIC_STAFF'] } satisfies Part<AdminUser>) as AdminUser;

beforeEach(() => {
  keys = [];
  answers = { 'GET /auth/me': anAccount({ id: 'ana', roles: ['SUPER_ADMIN'] }) satisfies Data<'/auth/me'> };
  document.cookie = 'XSRF-TOKEN=t';
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
  const Real = Request;
  vi.stubGlobal('Request', class extends Real {
    constructor(url: string, init: RequestInit = {}) { super(url, { ...init, signal: undefined }); }
  });
  vi.stubGlobal('fetch', async (input: Request | string) => {
    if (typeof input === 'string') return new Response(null, { status: 204 });
    const route = `${input.method} ${new URL(input.url).pathname.replace('/api/v1', '')}`;
    if (input.method === 'POST') keys.push(input.headers.get('Idempotency-Key'));
    return Response.json({ success: true, data: answers[route] ?? {}, meta: {} });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function mount(load: () => Promise<React.ReactNode>) {
  vi.resetModules();
  const { SessionProvider } = await import('@/lib/session');
  const { StepUpProvider } = await import('@/components/StepUp');
  const child = await load();
  await act(async () => {
    render(<SessionProvider><StepUpProvider>{child}</StepUpProvider></SessionProvider>);
    await tick();
  });
}

it.each([
  ['https://console.example.test/mfa/setup', 'https://console.example.test/mfa/setup'],
  ['javascript:alert(1)', null],
  [null, null],
])('the reset result says where to set it up again (%s)', async (setup_url, href) => {
  answers['POST /admin/users/u9/mfa-reset'] = { status: 'RESET', setup_url } satisfies ResetAnswer; // the contract documents no body for this call, so: the type the screen reads
  await mount(async () => {
    const { StaffMfaReset } = await import('@/components/StaffMfaReset');
    return <StaffMfaReset user={user} onReset={() => undefined} />;
  });
  fireEvent.change(screen.getByLabelText('Reason for the reset'), { target: { value: 'Ticket 42: phone lost' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Reset two-step sign-in' }));
    await tick();
  });
  expect(keys).toHaveLength(1);
  expect(keys[0]).toBeTruthy();
  if (href) expect(screen.getByRole('link', { name: href }).getAttribute('href')).toBe(href);
  else {
    expect(screen.getByRole('status').textContent).toContain('they ask their administrator for the address');
    expect(screen.queryByRole('link')).toBeNull();
  }
});

it.each([['2026-12-20T03:00:00Z', 1], [null, 0]])('a role request shows a recent reset (%s)', async (at, shown) => {
  answers['GET /admin/role-grant-requests'] = [{
    id: 'r1', role: 'FINANCE_OFFICER', action: 'GRANT', status: 'PENDING', target: { id: 'u9', email: 'staff@example.test' }, requested_by: { id: 'u2', email: 'other@example.test' },
    request_reason: 'Ticket 43', expires_at: '2030-01-01T00:00:00Z', decided_by: null, decided_at: null, decision_reason: null, created_at: '2026-12-22T00:00:00Z',
    can_approve: true, can_reject: true, can_cancel: false, target_mfa_reset_at: at,
  }] satisfies Data<'/admin/role-grant-requests'>;
  await mount(async () => {
    const Page = (await import('@/app/(console)/role-requests/page')).default;
    return <Page />;
  });
  expect(screen.queryAllByText(/Two-step sign-in was reset on/)).toHaveLength(shown);
});
