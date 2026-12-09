'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { AccountDetails, Person, VerificationBadge, When } from '@/components/payouts';
import { CreatePayoutForm, SetAccountForm, VerifyDialog, type Outcome } from '@/components/payout-forms';
import { Badge, Button, Card, Notice, PageHeader, StateMessage } from '@/components/ui';
import { api, ApiError, userMessage } from '@/lib/api';
import { PROCESS_ROLES, UUID, money, settle, short, type PayoutAccount } from '@/lib/payouts';
import { hasRole, useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

/** One doctor's payout account: read it, set or replace it, have a second person verify it, and start a payout. */
export default function DoctorPayoutAccount() {
  const { doctorId } = useParams<{ doctorId: string }>();
  const { account: me } = useSession();
  const canProcess = hasRole(me, ...PROCESS_ROLES);
  const valid = UUID.test(doctorId);
  const { data, error, loading, reload } = useLoad(async () => {
    if (!valid) throw new ApiError(404, { message: 'That is not a doctor profile ID.' });
    return settle(await api.GET('/admin/doctors/{doctorProfileId}/payout-account', { params: { path: { doctorProfileId: doctorId } } }));
  }, [doctorId]);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [verifying, setVerifying] = useState<PayoutAccount | null>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  useEffect(() => { if (outcome) outcomeBox.current?.focus(); }, [outcome]);

  if (loading && !data) return <StateMessage state="loading" message="Loading payout account" />;
  if (!data) {
    const status = error instanceof ApiError ? error.status : null;
    return <StateMessage state="error" message={status === 403 ? 'You do not have permission to see payout accounts.' : status === 404 ? 'This doctor was not found.' : userMessage(error)} onRetry={reload} />;
  }
  const account = data.account;
  const done = (result: Outcome) => { setVerifying(null); setOutcome(result); reload(); };
  const setByMe = account?.set_by === me?.id;

  return (
    <>
      <PageHeader
        title="Doctor payout account"
        description={`Doctor profile ${short(doctorId)}. Payouts are bank transfers made outside MediConnect. Only the last four digits of an account number are ever shown.`}
        actions={<Link className="button-link" href="/payouts">All payouts</Link>}
      />
      {error ? <Notice tone="warning">The page could not be read again just now: {userMessage(error)} What you see may be out of date. <Button variant="secondary" onClick={reload} loading={loading}>Read again</Button></Notice> : null}
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? (
          <Notice tone={outcome.tone}>
            {outcome.text}{outcome.href ? <> <Link href={outcome.href}>{outcome.linkText ?? 'Open'}</Link></> : null}
          </Notice>
        ) : null}
      </div>

      <Card title="Balance">
        <dl className="details">
          <dt>Available to pay out</dt><dd><strong>{money(data.withdrawable)}</strong></dd>
          <dt>Smallest payout</dt><dd>{money(data.minimum_amount)}</dd>
          <dt>Held after a visit</dt><dd>{data.hold_days_after_completion} days after an appointment is completed</dd>
          <dt>Held after an account change</dt><dd>{data.account_change_hold_hours} hours</dd>
        </dl>
        <p className="muted">Earnings of completed appointments past the hold, with no open refund, less amounts already set aside for payouts. Recorded balance as read just now.</p>
      </Card>

      <Card title="Current account">
        {account ? (
          <>
            <div className="badges">
              <VerificationBadge status={account.verification_status} />
              <Badge tone="neutral">{account.status === 'ACTIVE' ? 'Active' : 'Retired'}</Badge>
            </div>
            <AccountDetails account={account} />
            <dl className="details">
              <dt>Set</dt><dd><When at={account.created_at} /> by <Person id={account.set_by} me={me?.id} /></dd>
              <dt>Verified</dt><dd>{account.verified_at ? <><When at={account.verified_at} /> by <Person id={account.verified_by} me={me?.id} /></> : 'Not yet'}</dd>
            </dl>
            {account.verification_status === 'PENDING' ? (
              canProcess ? (
                setByMe ? (
                  <Notice tone="info">You set this account, so a different finance user must verify it. Nothing can be paid to it until then.</Notice>
                ) : (
                  <div className="stack">
                    <Notice tone="warning">This account is not verified. Nothing can be paid to it until a second person checks it.</Notice>
                    <div className="row-actions"><Button onClick={() => { setOutcome(null); setVerifying(account); }}>Verify this account</Button></div>
                  </div>
                )
              ) : (
                <Notice tone="warning">This account is not verified. A finance officer who did not set it must verify it.</Notice>
              )
            ) : null}
          </>
        ) : (
          <p className="muted">No payout account is set for this doctor. No payout can be made until one is set and verified.</p>
        )}
      </Card>

      {canProcess ? (
        <>
          <Card title="Set or replace the account"><SetAccountForm doctorId={doctorId} hours={data.account_change_hold_hours} onDone={done} /></Card>
          <Card title="Create a payout"><CreatePayoutForm doctorId={doctorId} summary={data} onDone={done} onStale={reload} /></Card>
        </>
      ) : (
        <p className="muted">Only finance officers can change the account or create payouts.</p>
      )}

      <VerifyDialog key={verifying?.id ?? 'none'} doctorId={doctorId} account={verifying} onClose={() => setVerifying(null)} onDone={done} />
    </>
  );
}
