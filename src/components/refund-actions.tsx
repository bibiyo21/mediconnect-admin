'use client';

/**
 * The two-person actions on a refund (D-10e, D-10f, D-10g): close an entry without an amount, send a refused one again,
 * record a manual return with proof, or record what was settled outside MediConnect. The server lists what may be asked (`available_actions`) and who may approve
 * (`can_approve`) or reject (`can_reject`). The proof file and its name are held in memory only: never in storage, the URL or the console.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useStepUp } from '@/components/StepUp';
import { Badge, Button, Notice, SelectField, TextField } from '@/components/ui';
import { api, ApiError, fieldError, formatDateTime, StepUpCancelled, unwrap, userMessage } from '@/lib/api';
import { saveDocument } from '@/lib/hmo-documents';
import {
  ACTIONS, ACTION_REFUSALS, ACTION_STATUS, METHODS, PROOF_MAX_BYTES, formatMoney, formatReported, methodName, refundName, scanProblem, serverFailed, type Refund,
} from '@/lib/refunds';
import { useGuardedWrite } from '@/lib/useGuardedWrite';

type Kind = Refund['available_actions'][number];
/** Ask for a new action, or decide a waiting one. */
type Target =
  | { refund: Refund; type: 'ask'; kind: Kind }
  | { refund: Refund; type: 'approve' | 'reject'; kind: Kind; actionId: string };
type Outcome = { tone: 'success' | 'warning' | 'error'; text: string };
type Fields = { reason: string; method: string; reference: string; returnedOn: string; proof: File | null };
type Errors = Partial<Record<keyof Fields, string>>;

export interface RefundActionsApi {
  start: (target: Target) => void;
  /** A request with no answer: nothing else is sent until it is repeated or given up. */
  blocked: boolean;
}

const EMPTY: Fields = { reason: '', method: '', reference: '', returnedOn: '', proof: null };
const short = (refund: Refund) => refund.id.slice(-6);
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
const keyOf = (t: Target) => `${t.refund.id}:${t.type === 'ask' ? t.kind : `${t.type}:${t.actionId}`}`;
const title = (t: Target) =>
  t.type === 'ask' ? `${ACTIONS[t.kind].ask}?` : `${t.type === 'approve' ? 'Approve' : 'Reject'} the request: ${ACTIONS[t.kind].name.toLowerCase()}?`;

export function useRefundActions({ clear, finish, reload }: { clear: () => void; finish: (outcome: Outcome) => void; reload: () => void }) {
  const guard = useGuardedWrite();
  const [target, setTarget] = useState<Target | null>(null);
  const [unanswered, setUnanswered] = useState<Target | null>(null);
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState<unknown>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (target && !dialog.current?.open) dialog.current?.showModal();
    if (!target && dialog.current?.open) dialog.current.close();
  }, [target]);

  const unknown = Boolean(target && guard.pending?.kind === keyOf(target));
  const blocked = Boolean(guard.pending);

  const start = (next: Target) => {
    setFields(EMPTY);
    setErrors({});
    setError(null);
    clear();
    setTarget(next);
  };

  const done = (outcome: Outcome) => {
    guard.discard();
    setUnanswered(null);
    setTarget(null);
    finish(outcome);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target || guard.busy) return;
    const t = target;
    if (!unknown) {
      const found = validate(t, fields);
      setErrors(found);
      if (Object.keys(found).length > 0) return;
    }
    setError(null);
    const path = { refundId: t.refund.id };
    const result = await guard.run(keyOf(t), unknown ? guard.pending?.body : body(t, fields), async (key, sent) => {
      const header = { 'Idempotency-Key': key };
      if (t.type === 'ask') {
        return unwrap(await api.POST('/admin/refunds/{refundId}/actions', { params: { path, header }, body: sent as never, bodySerializer: (b) => b as unknown as FormData }));
      }
      const url = t.type === 'approve' ? '/admin/refunds/{refundId}/actions/{actionId}/approve' : '/admin/refunds/{refundId}/actions/{actionId}/reject';
      return unwrap(await api.POST(url, { params: { path: { ...path, actionId: t.actionId }, header }, body: sent as { reason: string } }));
    });
    if (result.ok) return done(succeeded(t, result.value as Refund));
    if (result.skipped) return;

    const e = result.error;
    const what = `${refundName(t.refund)} (${short(t.refund)})`;
    const api_ = e instanceof ApiError ? e : null;
    const earlier = result.retried ? ' Your earlier request may be what changed it.' : '';
    if (e instanceof StepUpCancelled) {
      setError(new Error('Verification cancelled. Nothing new was sent.'));
    } else if (api_?.code === 'IDEMPOTENCY_AUTHORITY_CHANGED' || (result.retried && api_?.status === 403)) {
      done({ tone: 'warning', text: `Your access changed. Your earlier request for the ${what} may have gone through. Check its status before doing anything else.` });
    } else if (api_?.status === 409 && api_.reasonCode && ACTION_REFUSALS[api_.reasonCode]) {
      done({ tone: 'warning', text: `The ${what}: ${ACTION_REFUSALS[api_.reasonCode]}${earlier} The list has been read again.` });
    } else if (api_?.status === 404 || api_?.code === 'INVALID_STATE_TRANSITION') {
      done({ tone: 'warning', text: `The ${what}: ${userMessage(e)}${earlier} The list has been read again.` });
    } else if (api_?.status === 403) {
      done({ tone: 'error', text: `You cannot do this for the ${what}. Someone else must, or your access changed. Nothing was changed.` });
    } else {
      setUnanswered(t);
      setError(e);
      setErrors({
        reason: fieldError(e, 'reason'), method: fieldError(e, 'method'), reference: fieldError(e, 'reference'),
        returnedOn: fieldError(e, 'returned_on'), proof: fieldError(e, 'proof'),
      });
    }
  };

  const close = () => {
    setTarget(null);
    if (unknown) reload();
  };

  const set = (patch: Partial<Fields>) => setFields((f) => ({ ...f, ...patch }));
  const manual = target?.type === 'ask' && target.kind === 'MANUAL_RETURN';
  const outside = target?.type === 'ask' && target.kind === 'HANDLED_OUTSIDE';

  const banner: ReactNode = guard.pending && unanswered && !target ? (
    <Notice tone="warning">
      <p>No answer to your request for the {refundName(unanswered.refund)} ({short(unanswered.refund)}). It may or may not have gone through. Check the refund below. Until this is settled you cannot make or decide another request here; approving and rejecting refunds still works.</p>
      <div className="row-actions">
        <Button variant="secondary" onClick={() => { setError(null); setTarget(unanswered); }}>Try the same request again</Button>
        <Button variant="secondary" onClick={() => { guard.discard(); setUnanswered(null); reload(); }}>I have checked it</Button>
      </div>
    </Notice>
  ) : null;

  const view = (
    <dialog ref={dialog} className="dialog" aria-labelledby="action-title" onCancel={(e) => { e.preventDefault(); if (!guard.busy) close(); }}>
      {target ? (
        <form onSubmit={submit} className="stack" noValidate>
          <h2 id="action-title">{title(target)}</h2>
          <p>
            <strong>{refundName(target.refund)}</strong> ({short(target.refund)}).{' '}
            {target.type === 'reject' ? 'Nothing moves. Your reason is saved on the request.' : ACTIONS[target.kind].effect}
            {target.type === 'ask' ? ' Nothing happens until a different Finance person approves.' : null}
          </p>
          {target.type === 'ask' ? null : <Asked refund={target.refund} actionId={target.actionId} />}
          {unknown ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be applied twice.</Notice> : null}
          {error && !Object.values(errors).some(Boolean) && !(unknown && serverFailed(error)) ? <Notice tone="error">{failureText(error)}</Notice> : null}
          {unknown ? null : (
            <>
              {manual ? (
                <>
                  <SelectField label="How the money went back" value={fields.method} onChange={(e) => set({ method: e.target.value })} error={errors.method} required>
                    <option value="">Choose one</option>
                    {Object.entries(METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </SelectField>
                  <TextField label="Transaction reference" maxLength={100} required autoComplete="off" value={fields.reference} error={errors.reference} onChange={(e) => set({ reference: e.target.value })} />
                  <TextField label="Date sent" type="date" max={today()} required value={fields.returnedOn} error={errors.returnedOn} onChange={(e) => set({ returnedOn: e.target.value })} />
                  <TextField label="Proof (PDF, JPEG or PNG, up to 10 MB)" type="file" accept="application/pdf,image/jpeg,image/png" required error={errors.proof} onChange={(e) => set({ proof: e.target.files?.[0] ?? null })} />
                </>
              ) : null}
              {outside ? (
                <>
                  <TextField label="Outside record reference" hint="For example a bank or provider reference, or a case number." maxLength={100} required autoComplete="off" value={fields.reference} error={errors.reference} onChange={(e) => set({ reference: e.target.value })} />
                  <TextField label="Date settled" type="date" max={today()} required value={fields.returnedOn} error={errors.returnedOn} onChange={(e) => set({ returnedOn: e.target.value })} />
                </>
              ) : null}
              <TextField label="Reason" hint="Kept in the audit log. The patient does not see it." maxLength={500} required value={fields.reason} readOnly={guard.busy} error={errors.reason} onChange={(e) => set({ reason: e.target.value })} />
            </>
          )}
          <div className="dialog__actions">
            <Button type="button" variant="secondary" disabled={guard.busy} onClick={close}>{unknown ? 'Close and check' : 'Cancel'}</Button>
            <Button type="submit" variant={target.type === 'reject' ? 'danger' : 'primary'} loading={guard.busy}>
              {unknown ? 'Try again' : target.type === 'ask' ? 'Send request' : target.type === 'approve' ? 'Approve request' : 'Reject request'}
            </Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );

  return { start, blocked, unanswered: banner, dialog: view };
}

/** What the person who asked recorded, so the approver sees it where they decide. */
function Asked({ refund, actionId }: { refund: Refund; actionId: string }) {
  const a = refund.actions.find((x) => x.id === actionId);
  if (!a) return null;
  return (
    <dl className="details">
      {a.provider_reported ? (
        <><dt>Amount the provider named when asked</dt><dd>{formatReported(a.provider_reported)}</dd></>
      ) : a.action === 'HANDLED_OUTSIDE' && refund.outside_books ? (
        <><dt>Not in MediConnect&apos;s books</dt><dd>{formatReported(refund.outside_books)}</dd></>
      ) : null}
      {a.method ? <><dt>Method</dt><dd>{methodName(a.method)}</dd></> : null}
      {a.reference ? <><dt>Reference</dt><dd>{a.reference}</dd></> : null}
      {a.returned_on ? <><dt>{a.action === 'HANDLED_OUTSIDE' ? 'Date settled' : 'Date sent'}</dt><dd>{a.returned_on}</dd></> : null}
    </dl>
  );
}

function validate(t: Target, f: Fields): Errors {
  const errors: Errors = {};
  if (t.type === 'ask' && t.kind === 'MANUAL_RETURN') {
    if (!f.method) errors.method = 'Choose how the money went back.';
    if (f.reference.trim().length < 3) errors.reference = 'Give the transaction reference (at least 3 characters).';
    if (!f.returnedOn || f.returnedOn > today()) errors.returnedOn = 'Give the day the money was sent, not in the future.';
    if (!f.proof) errors.proof = 'Attach the proof.';
    else if (f.proof.size > PROOF_MAX_BYTES) errors.proof = 'This file is over 10 MB. Attach a smaller one.';
  }
  if (t.type === 'ask' && t.kind === 'HANDLED_OUTSIDE') {
    if (f.reference.trim().length < 3) errors.reference = 'Give the outside record reference (at least 3 characters).';
    if (!f.returnedOn || f.returnedOn > today()) errors.returnedOn = 'Give the day it was settled, not in the future.';
  }
  if (f.reason.trim().length < 5) errors.reason = 'Give a reason of at least 5 characters.';
  return errors;
}

function body(t: Target, f: Fields): FormData | { reason: string } {
  if (t.type !== 'ask') return { reason: f.reason.trim() };
  const data = new FormData();
  data.set('action', t.kind);
  data.set('reason', f.reason.trim());
  if (t.kind === 'MANUAL_RETURN' && f.proof) {
    data.set('method', f.method);
    data.set('reference', f.reference.trim());
    data.set('returned_on', f.returnedOn);
    data.set('proof', f.proof);
  }
  if (t.kind === 'HANDLED_OUTSIDE') {
    data.set('reference', f.reference.trim());
    data.set('returned_on', f.returnedOn);
  }
  return data;
}

function failureText(error: unknown): string {
  if (error instanceof ApiError && error.code === 'DEPENDENCY_UNAVAILABLE') return 'The payment provider is not available. Nothing was decided. Please try again later.';
  if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') return 'Another change to this payment is in progress. Please try again.';
  if (error instanceof Error && !(error instanceof ApiError) && error.message.startsWith('Verification')) return error.message;
  return userMessage(error);
}

/** Says only what the server's answer shows. */
function succeeded(t: Target, refund: Refund): Outcome {
  const what = `${refundName(t.refund)} (${short(t.refund)})`;
  if (t.type === 'ask') return { tone: 'success', text: `Request saved for the ${what}. A different Finance person must approve it. Nothing has moved yet.` };
  if (t.type === 'reject') return { tone: 'success', text: `Rejected the request for the ${what}. Nothing moved.` };
  if (t.kind === 'HANDLED_OUTSIDE') return { tone: 'success', text: `Recorded the ${what} as handled outside MediConnect. No money was moved.` };
  if (refund.status === 'CLOSED') return { tone: 'success', text: `Closed the ${what}: no money. It no longer blocks a new payment.` };
  if (refund.returned_manually_at) return { tone: 'success', text: `Recorded the ${what} as returned another way.` };
  if (refund.status === 'SUCCEEDED') return { tone: 'success', text: `The payment provider confirmed the ${what}.` };
  if (refund.status === 'FAILED') return { tone: 'error', text: `Approved, but the ${what} failed again. No money has been returned.` };
  return { tone: 'success', text: `Approved the request for the ${what}. It is not refunded until the payment provider confirms.` };
}

/** The requests on one refund, and the buttons for what the server says may be asked. */
export function RefundRequests({ refund, actions }: { refund: Refund; actions: RefundActionsApi }) {
  const runWithStepUp = useStepUp();
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const rows = refund.actions;
  if (rows.length === 0 && refund.available_actions.length === 0) return null;

  const download = async (actionId: string) => {
    setDownloading(actionId);
    setDownloadError(null);
    try {
      const blob = await runWithStepUp(async () => {
        const { data, error, response } = await api.GET('/admin/refunds/{refundId}/actions/{actionId}/proof', { params: { path: { refundId: refund.id, actionId } }, parseAs: 'blob' });
        if (!response.ok) throw new ApiError(response.status, error as never);
        return data as unknown as Blob;
      });
      saveDocument(blob, `refund-proof-${actionId}`);
    } catch (e) {
      if (e instanceof ApiError && e.reasonCode === 'proof_not_available') setDownloadError(`${ACTION_REFUSALS.proof_not_available} Refresh the list.`);
      else if (e instanceof ApiError && e.status === 403 && e.code !== 'STEP_UP_REQUIRED') {
        setDownloadError('You cannot open this proof. You are connected to the booking or the money, or your access changed. Another Finance person must check it.');
      } else setDownloadError(userMessage(e));
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="stack">
      {rows.map((a) => {
        const name = ACTIONS[a.action].name.toLowerCase();
        const problem = scanProblem(a.proof_scan_status);
        return (
          <div key={a.id} className="stack" role="group" aria-label={`Request: ${name} (${short(refund)})`}>
            <div className="badges">
              <strong>Request: {name}</strong>
              <Badge tone={ACTION_STATUS[a.status].tone}>{ACTION_STATUS[a.status].label}</Badge>
            </div>
            <dl className="details">
              <dt>Reason</dt><dd>{a.reason}</dd>
              <dt>Asked</dt><dd>{formatDateTime(a.requested_at)} (Manila)</dd>
              <dt>Asked by (account ID)</dt><dd className="mono">{a.requested_by}</dd>
              {a.provider_reported ? <><dt>Amount the provider named when asked</dt><dd>{formatReported(a.provider_reported)}</dd></> : null}
              {a.method ? <><dt>Method</dt><dd>{methodName(a.method)}</dd></> : null}
              {a.reference ? <><dt>Reference</dt><dd>{a.reference}</dd></> : null}
              {a.returned_on ? <><dt>{a.action === 'HANDLED_OUTSIDE' ? 'Date settled' : 'Date sent'}</dt><dd>{a.returned_on}</dd></> : null}
              {a.proof_scan_status === 'CLEAN' ? <><dt>Proof</dt><dd>Scanned, clean</dd></> : null}
              {a.decided_at ? <><dt>Decided</dt><dd>{formatDateTime(a.decided_at)} (Manila)</dd></> : null}
              {a.decision_note ? <><dt>Decision reason</dt><dd>{a.decision_note}</dd></> : null}
            </dl>
            {problem ? <Notice tone={a.proof_scan_status === 'PENDING_SCAN' ? 'warning' : 'error'}>{problem}</Notice> : null}
            {a.status === 'PENDING' && !a.can_approve && (!problem || !a.can_reject) ? <p className="muted">A different Finance person must approve this: you made the request, or you are connected to the money.</p> : null}
            <div className="row-actions">
              {a.status === 'PENDING' && a.can_approve ? (
                <Button disabled={actions.blocked} onClick={() => actions.start({ refund, type: 'approve', kind: a.action, actionId: a.id })} aria-label={`Approve request: ${name} (${short(refund)})`}>Approve request</Button>
              ) : null}
              {a.status === 'PENDING' && a.can_reject ? (
                <Button variant="danger" disabled={actions.blocked} onClick={() => actions.start({ refund, type: 'reject', kind: a.action, actionId: a.id })} aria-label={`Reject request: ${name} (${short(refund)})`}>Reject request</Button>
              ) : null}
              {a.proof_scan_status === 'CLEAN' ? (
                <Button variant="secondary" loading={downloading === a.id} onClick={() => download(a.id)} aria-label={`Download proof: ${name} (${short(refund)})`}>Download proof</Button>
              ) : null}
            </div>
          </div>
        );
      })}
      {downloadError ? <Notice tone="error">{downloadError}</Notice> : null}
      {refund.available_actions.length > 0 ? (
        <div className="row-actions">
          {refund.available_actions.map((kind) => (
            <Button key={kind} variant="secondary" disabled={actions.blocked} onClick={() => actions.start({ refund, type: 'ask', kind })} aria-label={`${ACTIONS[kind].ask}: ${formatMoney(refund.amount)} (${short(refund)})`}>
              {ACTIONS[kind].ask}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
