'use client';

/**
 * Changes that need a second Super Admin: giving or removing a sensitive role, and resetting the two-step verification of an account
 * that holds one. The server says what this person may do with each request (can_approve, can_reject, can_cancel).
 */
import type { components } from '@mediconnect/api-client';
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, ApiError, fieldError, formatDateTime, StepUpCancelled, unwrap, userMessage } from '@/lib/api';
import { hasRole, useSession } from '@/lib/session';
import { useGuardedWrite } from '@/lib/useGuardedWrite';
import { useLoad } from '@/lib/useLoad';

type Request = components['schemas']['RoleGrantRequestResource'];
type Action = 'approve' | 'reject' | 'cancel';

const STATUS: Record<Request['status'], { label: string; tone: 'neutral' | 'success' | 'warning' | 'error' }> = {
  PENDING: { label: 'Waiting', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Rejected', tone: 'error' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
  EXPIRED: { label: 'Expired', tone: 'neutral' },
};

const WORDS: Record<Action, { button: string; title: string; done: string }> = {
  approve: { button: 'Approve', title: 'Approve this request?', done: 'approved' },
  reject: { button: 'Reject', title: 'Reject this request?', done: 'rejected' },
  cancel: { button: 'Cancel request', title: 'Cancel your request?', done: 'cancelled' },
};

export const what = (r: Pick<Request, 'action' | 'role'>) =>
  r.action === 'MFA_RESET' ? `Reset two-step verification (account holds ${r.role})` : r.action === 'REVOKE' ? `Remove the role ${r.role}` : `Give the role ${r.role}`;

const resetOn = (at: string) => `Two-step sign-in was reset on ${formatDateTime(at)} (Manila). Ask why before you approve.`;

export default function RoleRequests() {
  const { account } = useSession();
  if (!hasRole(account, 'SUPER_ADMIN')) return <StateMessage state="empty" message="Only Super Admins can see approval requests." />;
  return <Requests />;
}

function Requests() {
  const [status, setStatus] = useState<Request['status']>('PENDING');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<{ request: Request; action: Action } | null>(null);
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [error, setError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);
  const write = useGuardedWrite();
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  const { data, error: loadError, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/role-grant-requests', { params: { query: { status, page, per_page: 25 } } });
    return { rows: unwrap(result) as Request[], meta: (result.data as { meta?: { page: number; last_page: number; total: number } } | undefined)?.meta };
  }, [status, page]);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const unknown = write.pending !== null;
  const start = (request: Request, action: Action) => {
    write.discard();
    setReason('');
    setReasonError(undefined);
    setError(null);
    setOutcome(null);
    setOpen({ request, action });
  };
  const close = () => {
    setOpen(null);
    if (unknown) {
      write.discard();
      reload();
    }
  };
  const finish = (tone: 'success' | 'warning', text: string) => {
    write.discard();
    setOpen(null);
    setOutcome({ tone, text });
    reload();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!open) return;
    const { request, action } = open;
    const text = reason.trim();
    // Approving needs no reason; the server takes one of 5 characters or more when it is given.
    if (text.length < 5 && (action !== 'approve' || text.length > 0)) return setReasonError('Give a reason of at least 5 characters.');
    setReasonError(undefined);
    setError(null);
    const subject = `The request to ${what(request).toLowerCase()} for ${request.target.email}`;
    const result = await write.run(`${action}:${request.id}`, { reason: text }, async (key, body) => {
      const sent = { params: { path: { id: request.id }, header: { 'Idempotency-Key': key } } };
      if (action === 'approve') return unwrap(await api.POST('/admin/role-grant-requests/{id}/approve', { ...sent, body: body.reason ? body : {} }));
      return unwrap(await api.POST(action === 'reject' ? '/admin/role-grant-requests/{id}/reject' : '/admin/role-grant-requests/{id}/cancel', { ...sent, body }));
    });
    if (result.ok) return finish('success', `${subject} was ${WORDS[action].done}.`);
    const e = result.error;
    if (result.skipped) return;
    if (e instanceof StepUpCancelled) return setError(e);
    const http = e instanceof ApiError ? e.status : null;
    if ((e instanceof ApiError && e.code === 'INVALID_STATE_TRANSITION') || http === 404 || http === 403) {
      return finish('warning', `${subject} was not changed by this attempt: ${userMessage(e)}${result.retried ? ' Your earlier try may be what changed it. Check the other statuses.' : ''}`);
    }
    setError(e);
    setReasonError(fieldError(e, 'reason'));
  };

  const rows = data?.rows ?? [];
  return (
    <>
      <PageHeader title="Approvals" description="Changes to sensitive accounts happen only after a second Super Admin approves. A request lasts 72 hours." />
      <div ref={outcomeBox} tabIndex={-1} className="outcome">{outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}</div>
      <div className="filters">
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value as Request['status']); setPage(1); setOutcome(null); }}>
          {Object.entries(STATUS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        <Button variant="secondary" onClick={reload} loading={loading && Boolean(data)}>Refresh</Button>
      </div>
      {loading && !data ? <StateMessage state="loading" message="Loading requests" /> : null}
      {loadError ? <StateMessage state="error" message={userMessage(loadError)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!loadError && data && rows.length === 0 ? <StateMessage state="empty" message={`No requests with the status "${STATUS[status].label}".`} /> : null}
        {!loadError ? rows.map((r) => (
          <Card key={r.id} title={what(r)}>
            <p><Badge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Badge></p>
            <dl className="details">
              <dt>Account</dt><dd><Link href={`/users/${r.target.id}`}>{r.target.email}</Link></dd>
              <dt>Asked by</dt><dd>{r.requested_by.email}, {formatDateTime(r.created_at)}</dd>
              <dt>Reason</dt><dd>{r.request_reason}</dd>
              {r.status === 'PENDING' ? (<><dt>Expires</dt><dd>{formatDateTime(r.expires_at)}</dd></>) : null}
              {r.decided_at ? (<><dt>Decided</dt><dd>{formatDateTime(r.decided_at)}{r.decision_reason ? `: ${r.decision_reason}` : ''}</dd></>) : null}
            </dl>
            {r.status === 'PENDING' && r.target_mfa_reset_at ? <Notice tone="warning">{resetOn(r.target_mfa_reset_at)}</Notice> : null}
            {r.can_approve || r.can_reject || r.can_cancel ? (
              <div className="actions">
                {r.can_approve ? <Button onClick={() => start(r, 'approve')}>{WORDS.approve.button}</Button> : null}
                {r.can_reject ? <Button variant="danger" onClick={() => start(r, 'reject')}>{WORDS.reject.button}</Button> : null}
                {r.can_cancel ? <Button variant="secondary" onClick={() => start(r, 'cancel')}>{WORDS.cancel.button}</Button> : null}
              </div>
            ) : null}
            {r.status === 'PENDING' && !r.can_approve ? <p className="muted small">A different Super Admin, not the account itself, has to approve this.</p> : null}
          </Card>
        )) : null}
      </Results>
      {!loadError && data?.meta && (rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="decide-title" onCancel={(e) => { e.preventDefault(); if (!write.busy) close(); }}>
        {open ? (
          <form onSubmit={(e) => void submit(e)} className="stack" noValidate>
            <h2 id="decide-title">{WORDS[open.action].title}</h2>
            <p><strong>{what(open.request)}</strong> for {open.request.target.email}.{open.action === 'approve' && open.request.action === 'MFA_RESET' ? ' Approving signs the person out everywhere. They set two-step verification up again at the next sign-in.' : ''}</p>
            {open.action === 'approve' && open.request.target_mfa_reset_at ? <Notice tone="warning">{resetOn(open.request.target_mfa_reset_at)}</Notice> : null}
            {unknown ? <Notice tone="warning">We do not know if this went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
            {error && !reasonError ? <Notice tone="error">{userMessage(error)}</Notice> : null}
            <TextField label={open.action === 'approve' ? 'Note (optional)' : 'Reason'} hint="Kept in the audit log." maxLength={1000} required={open.action !== 'approve'}
              value={reason} readOnly={unknown || write.busy} error={reasonError} onChange={(e) => setReason(e.target.value)} />
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={write.busy} onClick={close}>{unknown ? 'Close and check' : 'Back'}</Button>
              <Button type="submit" variant={open.action === 'reject' ? 'danger' : 'primary'} loading={write.busy}>{unknown ? 'Try again' : WORDS[open.action].button}</Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </>
  );
}
