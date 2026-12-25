'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { VIEW_ROLES } from '@/lib/clinic-payments';
import { CONSOLE_ROLES, hasRole, useSession } from '@/lib/session';
import { UnreadContext, useUnreadCount } from './unread';
import { useWaitingBookings, WaitingContext, type Waiting } from './waiting';
import { countText } from '@/lib/approvals';
import { SessionUnavailable } from './SessionUnavailable';
import { StepUpProvider } from './StepUp';
import { Button, StateMessage } from './ui';
import { useLeave } from './useLeave';

const NAV = [
  { href: '/', label: 'Overview', roles: ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT'] },
  { href: '/users', label: 'Users', roles: ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'SUPPORT_AGENT'] },
  { href: '/role-requests', label: 'Approvals', roles: ['SUPER_ADMIN'] }, // roles.manage: two-person role and two-step changes
  { href: '/clinics', label: 'Clinics', roles: ['SUPER_ADMIN', 'ADMIN', 'CLINIC_MANAGER', 'CLINIC_STAFF'] },
  { href: '/appointments', label: 'Appointments', roles: ['CLINIC_MANAGER', 'CLINIC_STAFF'] },
  { href: '/doctors', label: 'Doctors', roles: ['SUPER_ADMIN', 'MEDICAL_ADMIN'] },
  { href: '/specialties', label: 'Specialties', roles: ['SUPER_ADMIN', 'MEDICAL_ADMIN'] },
  { href: '/coverage-checks', label: 'Coverage checks', roles: ['CLINIC_MANAGER', 'CLINIC_STAFF'] }, // hmos.verify_coverage
  { href: '/hmos', label: 'HMOs', roles: ['SUPER_ADMIN', 'ADMIN'] }, // hmos.verify, review_duplicates, merge
  { href: '/hmo-reviews', label: 'HMO reviews', roles: ['SUPER_ADMIN', 'ADMIN'] },
  { href: '/refunds', label: 'Refunds', roles: ['SUPER_ADMIN', 'FINANCE_OFFICER'] }, // refunds.approve
  { href: '/clinic-payments', label: 'Clinic payments', roles: VIEW_ROLES }, // payments.view
  { href: '/payouts', label: 'Payouts', roles: ['SUPER_ADMIN', 'ADMIN', 'FINANCE_OFFICER'] }, // payouts.view (global); changes are FINANCE_OFFICER only (owner, 2026-12-09)
  // reports.view (config/rbac.php): platform roles, plus clinic managers for their own clinics. Doctors cannot enter the console.
  { href: '/reports', label: 'Reports', roles: ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN', 'FINANCE_OFFICER', 'MODERATOR', 'CLINIC_MANAGER'] },
  { href: '/search', label: 'Search', roles: ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN'] },
  { href: '/audit-logs', label: 'Audit logs', roles: ['SUPER_ADMIN', 'ADMIN', 'MEDICAL_ADMIN'] },
  { href: '/settings', label: 'Settings', roles: ['SUPER_ADMIN', 'ADMIN'] },
];

/** Signed-in console frame. Navigation hides what a role cannot use; the API enforces it regardless. */
export function ConsoleShell({ children }: { children: ReactNode }) {
  const { status, account } = useSession();
  const { leave, leaving, leaveError } = useLeave();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (status === 'signedOut') router.replace('/sign-in');
    if (status === 'mfaSetupRequired') router.replace('/mfa/setup');
  }, [status, router]);

  if (status === 'unavailable') {
    // In place, without a redirect: the address stays, and signing in is a choice.
    return (
      <main id="content" className="centered stack">
        <h1>MediConnect Console</h1>
        <SessionUnavailable />
        <Link href="/sign-in">Sign in instead</Link>
      </main>
    );
  }

  if (status !== 'signedIn' || !account) {
    return <main id="content" className="centered"><StateMessage state="loading" message="Checking your sign-in" /></main>;
  }

  if (!hasRole(account, ...CONSOLE_ROLES)) {
    return (
      <main id="content" className="centered stack">
        <h1>No access</h1>
        <p>This account does not have a role that can use the MediConnect console.</p>
        <Button variant="secondary" loading={leaving} onClick={() => void leave()}>Sign out</Button>
        {leaveError}
      </main>
    );
  }

  // Everyone who can use the console has an inbox of their own.
  const items = [...NAV.filter((n) => hasRole(account, ...n.roles)), { href: '/notifications', label: 'Notifications' }];
  return (
    // Keyed by account: another account taking over the session never inherits this one's loaded data.
    <StepUpProvider key={account.id}>
      <SignedIn pathname={pathname} clinic={hasRole(account, 'CLINIC_MANAGER', 'CLINIC_STAFF')}>{(unread, waiting) => (
      <div className="console">
        <header className="console__header">
          <span className="console__brand">
            {/* eslint-disable-next-line @next/next/no-img-element -- static SVG; next/image adds nothing here */}
            <img src="/assets/brand/logo-mark.svg" alt="" width={28} height={28} className="brand-mark" />
            <span>MediConnect <span className="muted">Console</span></span>
          </span>
          <nav aria-label="Main" className="console__nav">
            {items.map((n) => {
              const current = n.href === '/' ? pathname === '/' : pathname.startsWith(n.href);
              return (
                <Link key={n.href} href={n.href} aria-current={current ? 'page' : undefined} className={current ? 'nav-link nav-link--current' : 'nav-link'}>
                  {n.label}
                  {n.href === '/notifications' && unread ? ` (${unread} unread)` : ''}
                  {n.href === '/appointments' && waiting.rows?.length ? ` (${countText(waiting.rows.length, waiting.more || waiting.unchecked === 'some')} to answer)` : ''}
                </Link>
              );
            })}
          </nav>
          <div className="console__account">
            <span className="muted" title={account.roles.join(', ')}>{account.email ?? account.mobile_masked}</span>
            <Link className="nav-link" href="/account/password" aria-current={pathname === '/account/password' ? 'page' : undefined}>Change password</Link>
            <Link className="nav-link" href="/account/recovery-codes" aria-current={pathname === '/account/recovery-codes' ? 'page' : undefined}>Recovery codes</Link>
            <Button variant="ghost" loading={leaving} onClick={() => void leave()}>Sign out</Button>
          </div>
        </header>
        <main id="content" className="console__main">
          {leaveError}
          {children}
        </main>
      </div>
      )}</SignedIn>
    </StepUpProvider>
  );
}

/** Mounted inside the per-account key, so the counts are never carried over to another account. */
function SignedIn({ pathname, clinic, children }: { pathname: string; clinic: boolean; children: (unread: number | null, waiting: Waiting) => ReactNode }) {
  const unread = useUnreadCount(pathname);
  const waiting = useWaitingBookings(pathname, clinic);
  return <UnreadContext.Provider value={unread}><WaitingContext.Provider value={waiting}>{children(unread.count, waiting)}</WaitingContext.Provider></UnreadContext.Provider>;
}
