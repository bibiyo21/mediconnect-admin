'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ActionDialog, AccountDetails, Person, VerificationBadge, When } from '@/components/payouts';
import { Badge, Button, Card, Notice, PageHeader, StateMessage } from '@/components/ui';
import { api, ApiError, StepUpCancelled, userMessage } from '@/lib/api';
import { BANK_REFERENCE, PROCESS_ROLES, STATUS, failure, fieldMessage, money, settle, short, type Failure, type Payout } from '@/lib/payouts';
import { hasRole, useSession } from '@/lib/session';
import { useGuardedWrite } from '@/lib/useGuardedWrite';
import { useLoad } from '@/lib/useLoad';

type Kind = 'approve' | 'mark-paid' | 'cancel';
type Outcome = { tone: 'success' | 'warning' | 'error'; text: string };
type Body = { reason: string; expected_status: 'DRAFT' | 'APPROVED' } | { bank_reference: string; expected_status: 'DRAFT' | 'APPROVED' };

const VERB: Record<Kind, string> = { approve: 'approval', 'mark-paid': 'recording as paid', cancel: 'cancellation' };

export default function PayoutDetail() {
  const { id } = useParams<{ id: string }>();
  const { account } = useSession();
  const canProcess = hasRole(account, ...PROCESS_ROLES);
  const write = useGuardedWrite();
  const { data, error, loading, reload } = useLoad(async () => settle(await api.GET('/admin/payouts/{id}', { params: { path: { id } } })), [id]);

  const [open, setOpen] = useState<Kind | null>(null);
  const [text, setText] = useState('');
  const [checked, setChecked] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; check?: string }>({});
  const [fail, setFail] = useState<Failure | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  const attemptStatus = useRef<string | null>(null);

  useEffect(() => { if (outcome) outcomeBox.current?.focus(); }, [outcome]);

  // A read that shows the payout in a different state settles any request that got no answer.
  const { pending, discard } = write;
  useEffect(() => {
    if (pending && data && attemptStatus.current && data.status !== attemptStatus.current) {
      discard();
      setOutcome({ tone: 'warning', text: `This payout is now "${STATUS[data.status].label}". Your earlier request for ${VERB[pending.kind as Kind]} may be what changed it. Check the details below.` });
    }
  }, [data, pending, discard]);

  if (loading && !data) return <StateMessage state="loading" message="Loading payout" />;
  if (error || !data) {
    const forbidden = error instanceof ApiError && error.status === 403;
    return <StateMessage state="error" message={forbidden ? 'You do not have permission to see this payout.' : error instanceof ApiError && error.status === 404 ? 'This payout was not found.' : userMessage(error)} onRetry={reload} />;
  }
  const p: Payout = data;
  const tag = `${money(p.amount)} payout (${short(p.id)})`;
  const unknown = pending?.kind as Kind | undefined;

  const start = (kind: Kind) => {
    const earlier = write.pending?.kind === kind ? (write.pending.body as Body) : null;
    setText(earlier ? ('reason' in earlier ? earlier.reason : earlier.bank_reference) : '');
    setChecked(Boolean(earlier));
    setProblem({});
    setFail(null);
    setOutcome(null);
    setOpen(kind);
  };

  const finish = (result: Outcome) => {
    setOpen(null);
    setOutcome(result);
    reload();
  };

  const submit = async () => {
    if (!open) return;
    const kind = open;
    const earlier = write.pending?.kind === kind;
    const value = text.trim();
    if (!earlier) {
      if (kind === 'mark-paid') {
        if (!BANK_REFERENCE.test(value)) return setProblem({ field: 'Enter the bank\'s reference: 6 to 64 letters, digits or . _ / -' });
        if (!checked) return setProblem({ check: 'Confirm that the transfer has already been made.' });
      } else {
        if (value.length < 5) return setProblem({ field: 'Give a reason of at least 5 characters.' });
        if (kind === 'cancel' && p.status === 'APPROVED' && !checked) return setProblem({ check: 'Confirm that no transfer was made for this payout.' });
      }
    }
    setProblem({});
    setFail(null);
    attemptStatus.current = p.status;
    // The status this page displayed: the server refuses if the payout is in another state by now.
    const expected = p.status as 'DRAFT' | 'APPROVED';
    const body: Body = kind === 'mark-paid' ? { bank_reference: value, expected_status: expected } : { reason: value, expected_status: expected };
    const result = await write.run(kind, body, async (key, sent) => {
      const params = { path: { id: p.id }, header: { 'Idempotency-Key': key } };
      if (kind === 'mark-paid') return settle(await api.POST('/admin/payouts/{id}/mark-paid', { params, body: sent as { bank_reference: string; expected_status: 'DRAFT' | 'APPROVED' } }));
      if (kind === 'approve') return settle(await api.POST('/admin/payouts/{id}/approve', { params, body: sent as { reason: string; expected_status: 'DRAFT' | 'APPROVED' } }));
      return settle(await api.POST('/admin/payouts/{id}/cancel', { params, body: sent as { reason: string; expected_status: 'DRAFT' | 'APPROVED' } }));
    });
    if (result.ok) {
      const done = {
        approve: `Approved the ${tag}. No money has moved: the transfer is made outside MediConnect, then recorded here.`,
        'mark-paid': `Recorded the ${tag} as paid. This is a record of a transfer already made; MediConnect did not send money.`,
        cancel: `Cancelled the ${tag}. The amount is available to the doctor's balance again.`,
      }[kind];
      return finish({ tone: 'success', text: done });
    }
    if (result.skipped) return;
    const { error: e, retried } = result;
    if (e instanceof StepUpCancelled) return setFail({ tone: 'warning', text: 'Verification cancelled. Nothing new was sent.' });
    const explained = failure(e, kind, retried);
    if (explained?.stale) return finish({ tone: explained.tone, text: explained.text });
    const fieldText = fieldMessage(e, kind === 'mark-paid' ? 'bank_reference' : 'reason');
    if (fieldText) return setProblem({ field: fieldText });
    setFail(explained ?? { tone: 'error', text: userMessage(e) });
  };

  const close = () => { setOpen(null); if (write.pending) reload(); };
  const account_ = p.account;
  const mine = account?.id;

  return (
    <>
      <PageHeader
        title={`Payout ${short(p.id)}`}
        description="Payouts are bank transfers made outside MediConnect. Approving moves no money; marking paid records a transfer that has already been made."
        actions={<Link className="button-link" href="/payouts">All payouts</Link>}
      />
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>

      <Card title={tag}>
        <div className="badges">
          <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
          {account_ ? <VerificationBadge status={account_.verification_status} /> : <Badge tone="error">No account named</Badge>}
        </div>
        <dl className="details">
          <dt>Amount</dt><dd><strong>{money(p.amount)}</strong> <span className="muted">({p.amount.amount} minor units, {p.amount.currency})</span></dd>
          <dt>Doctor</dt><dd>{p.doctor_name ?? 'Doctor'} · <Link href={`/payouts/doctors/${p.doctor_profile_id}`}>payout account</Link></dd>
          <dt>Created</dt><dd><When at={p.created_at} /> by <Person id={p.created_by} me={mine} /></dd>
          <dt>Approved</dt><dd>{p.approved_at ? <><When at={p.approved_at} /> by <Person id={p.approved_by} me={mine} /></> : 'Not yet'}</dd>
          {p.approval_note ? <><dt>Approval reason</dt><dd>{p.approval_note}</dd></> : null}
          <dt>Recorded as paid</dt><dd>{p.paid_at ? <><When at={p.paid_at} /></> : 'Not yet'}</dd>
          {p.bank_reference ? <><dt>Bank reference</dt><dd className="mono">{p.bank_reference}</dd></> : null}
          {p.cancelled_at ? <><dt>Cancelled</dt><dd><When at={p.cancelled_at} /></dd></> : null}
          {p.cancel_reason ? <><dt>Cancel reason</dt><dd>{p.cancel_reason}</dd></> : null}
        </dl>
      </Card>

      {account_ ? (
        <Card title="Destination account">
          <AccountDetails account={account_} />
          {account_.verification_status !== 'VERIFIED' ? (
            <Notice tone="warning">This account has not been verified. It cannot be approved or paid until a different finance user verifies it on the <Link href={`/payouts/doctors/${p.doctor_profile_id}`}>payout account page</Link>.</Notice>
          ) : null}
        </Card>
      ) : null}

      {p.status === 'DRAFT' || p.status === 'APPROVED' ? (
        canProcess ? (
          unknown ? (
            <Card title="Request with no answer">
              <Notice tone="warning">No answer to your {VERB[unknown]} request yet. It may or may not have gone through. You can only send that same request again, or check the status first.</Notice>
              <div className="row-actions">
                <Button variant="secondary" onClick={() => start(unknown)}>Try {VERB[unknown]} again</Button>
                <Button variant="secondary" onClick={reload} loading={loading}>Check status</Button>
              </div>
            </Card>
          ) : (
            <Card title="Actions">
              {p.status === 'DRAFT' && !p.can_approve ? <p className="muted">Someone else must approve this payout: you created it, or you are connected to the doctor.</p> : null}
              <div className="row-actions">
                {p.status === 'DRAFT' && p.can_approve ? <Button onClick={() => start('approve')} aria-label={`Approve ${tag}`}>Approve</Button> : null}
                {p.status === 'APPROVED' ? <Button onClick={() => start('mark-paid')} aria-label={`Record as paid: ${tag}`}>Record as paid</Button> : null}
                <Button variant="danger" onClick={() => start('cancel')} aria-label={`Cancel payout: ${tag}`}>Cancel payout</Button>
              </div>
            </Card>
          )
        ) : (
          <p className="muted">Only finance officers can approve, record or cancel payouts.</p>
        )
      ) : null}

      <ActionDialog
        open={open === 'approve'} title="Approve this payout?" submitLabel="Approve payout" busy={write.busy} unknown={unknown === 'approve'} failure={open === 'approve' ? fail : null}
        field={{ label: 'Reason', hint: 'Kept in the audit log. Do not enter an account number.', maxLength: 500, value: text, error: problem.field, onChange: setText }}
        onSubmit={() => void submit()} onClose={close}
      >
        <p>
          <strong>{money(p.amount)}</strong> to {p.doctor_name ?? 'the doctor'}{account_ ? <>, account {account_.masked_number} ({account_.account_name})</> : null}.
          Approving moves no money. After approval, the account cannot be changed until the payout is recorded or cancelled.
        </p>
      </ActionDialog>

      <ActionDialog
        open={open === 'mark-paid'} title="Record this payout as paid?" submitLabel="Record as paid" busy={write.busy} unknown={unknown === 'mark-paid'} failure={open === 'mark-paid' ? fail : null}
        field={{ label: 'Bank reference', hint: 'The reference the bank gave for the transfer. 6 to 64 letters, digits or . _ / -. Each reference can be used once.', maxLength: 64, value: text, error: problem.field, onChange: setText }}
        check="The transfer has already been made, and I have the bank's reference." checked={checked} onCheck={setChecked} checkError={problem.check}
        onSubmit={() => void submit()} onClose={close}
      >
        <Notice tone="warning">This records a transfer that was already made outside MediConnect. MediConnect does not send money. It cannot be undone.</Notice>
        <p><strong>{money(p.amount)}</strong> to {p.doctor_name ?? 'the doctor'}{account_ ? <>, account {account_.masked_number} ({account_.account_name})</> : null}.</p>
      </ActionDialog>

      <ActionDialog
        open={open === 'cancel'} title="Cancel this payout?" submitLabel="Cancel payout" variant="danger" busy={write.busy} unknown={unknown === 'cancel'} failure={open === 'cancel' ? fail : null}
        field={{ label: 'Reason', hint: 'Kept in the audit log. Do not enter an account number.', maxLength: 500, value: text, error: problem.field, onChange: setText }}
        check={p.status === 'APPROVED' ? 'No transfer was made for this payout.' : undefined} checked={checked} onCheck={setChecked} checkError={problem.check}
        onSubmit={() => void submit()} onClose={close}
      >
        <p>
          Cancelling puts <strong>{money(p.amount)}</strong> back in the doctor&apos;s balance, so it can be paid out again.
          {p.status === 'APPROVED' ? ' If the transfer was already made, do not cancel: record it as paid instead, or the doctor could be paid twice.' : ''}
        </p>
      </ActionDialog>
    </>
  );
}
