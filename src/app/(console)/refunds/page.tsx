'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { RefundRequests, useRefundActions, type RefundActionsApi } from '@/components/refund-actions';
import { useStepUp } from '@/components/StepUp';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, ApiError, fieldError, formatDateTime, newIdempotencyKey, prepareWrites, StepUpCancelled, unwrap, userMessage } from '@/lib/api';
import { waivedFeeText } from '@/lib/booking-fees';
import {
  CANCELLED_BY, CANCEL_REASONS, ELIGIBILITY, STATUS,
  formatMoney, formatReported, hasNoUsableAmount, isSetAside, outcomeUnknown, refundName, serverFailed, refundWhy, reviewOf, statusOf, whyNotDecidable, type Refund, type RefundStatus,
} from '@/lib/refunds';
import { useLoad } from '@/lib/useLoad';

type Decision = 'approve' | 'reject';
/** A decision that was sent and got no usable answer. A retry must repeat it exactly. */
type Pending = { key: string; decision: Decision; reason: string };
type Open = { refund: Refund; decision: Decision };
type Outcome = { tone: 'success' | 'warning' | 'error'; text: string };

const ref = (refund: Refund) => refund.id.slice(-6);

/** A status, or one of the two server filters that span statuses. */
type View = RefundStatus | 'needs_review' | 'outside_books';
type Meta = { page: number; last_page: number; total: number; needs_review_count?: number };

const EMPTY_TEXT = {
  needs_review: 'No refunds need review.',
  outside_books: 'No refunds differ from the payment provider\'s statement.',
};
// The contract types these as booleans; the server accepts 1, not "true".
const ON = 1 as unknown as boolean;

/** Refunds wait here until a second person approves or rejects them (D-10b, D-10d). */
export default function RefundsPage() {
  return <Suspense><Refunds /></Suspense>;
}

function Refunds() {
  const runWithStepUp = useStepUp();
  const query = useSearchParams();
  // A review notice links here with the refund it is about.
  const wanted = query.get('refund');
  const [view, setView] = useState<View>(query.get('view') === 'needs_review' ? 'needs_review' : 'REQUESTED');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<Open | null>(null);
  const [pending, setPending] = useState<Record<string, Pending>>({});
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  const { data, error: loadError, loading, stale, reload } = useLoad(async () => {
    const filter = view === 'needs_review' ? { needs_review: ON } : view === 'outside_books' ? { outside_books: ON } : { status: view };
    const result = await api.GET('/admin/refunds', { params: { query: { ...filter, page, per_page: 25 } } });
    const rows = unwrap(result);
    // A list read that shows a refund as decided settles any unanswered attempt on it.
    setPending((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !rows.some((r) => r.id === id && r.status !== 'REQUESTED'))));
    return { rows, meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [view, page]);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  const actions = useRefundActions({
    clear: () => setOutcome(null),
    finish: (result) => { setOutcome(result); reload(); },
    reload: () => reload(),
  });

  const needsReview = data?.meta?.needs_review_count;

  // Once: move to the refund the link named, when its card arrives.
  const found = useRef(false);
  useEffect(() => {
    if (!wanted || found.current || !data) return;
    const card = document.getElementById(`refund-${wanted}`);
    if (card) {
      found.current = true;
      card.focus();
    }
  }, [wanted, data]);

  const show = (next: View) => {
    setView(next);
    setPage(1);
    setOutcome(null);
  };

  // The card that was acted on may be gone, so focus follows the result.
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const start = (refund: Refund, decision: Decision) => {
    setReason(pending[refund.id]?.reason ?? '');
    setError(null);
    setReasonError(undefined);
    setOutcome(null);
    setOpen({ refund, decision });
  };

  const forget = (id: string) => setPending((all) => Object.fromEntries(Object.entries(all).filter(([k]) => k !== id)));

  /** The decision is settled one way or another: close, say what happened and read the list again. */
  const finish = (refund: Refund, result: Outcome) => {
    forget(refund.id);
    setOpen(null);
    setOutcome(result);
    reload();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!open || busy) return;
    const { refund, decision } = open;
    const earlier = pending[refund.id];
    const text = earlier?.reason ?? reason.trim();
    if (text.length < 5) {
      setReasonError('Give a reason of at least 5 characters.');
      return;
    }
    const attempt = earlier ?? { key: newIdempotencyKey(), decision, reason: text };
    const what = `${refundName(refund)} (${ref(refund)})`;
    let sent = false;
    setBusy(true);
    setError(null);
    setReasonError(undefined);
    try {
      const updated = await runWithStepUp(async () => {
        sent = false;
        await prepareWrites();
        sent = true;
        const path = attempt.decision === 'approve' ? '/admin/refunds/{refundId}/approve' : '/admin/refunds/{refundId}/reject';
        return unwrap(await api.POST(path, { params: { path: { refundId: refund.id }, header: { 'Idempotency-Key': attempt.key } }, body: { reason: attempt.reason } }));
      });
      finish(refund, decided(updated, what));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      const status = e instanceof ApiError ? e.status : null;
      if (e instanceof StepUpCancelled) {
        setError(earlier ? new Error('step-up') : e);
      } else if (code === 'IDEMPOTENCY_AUTHORITY_CHANGED' || (earlier && status === 403)) {
        finish(refund, { tone: 'warning', text: `Your access changed. Your earlier request for the ${what} may have gone through. Check its status before doing anything else.` });
      } else if (earlier && (code === 'INVALID_STATE_TRANSITION' || status === 404)) {
        // A server error can follow a saved decision, so the refusal may be caused by our own first try.
        finish(refund, { tone: 'warning', text: `The ${what} can no longer be decided: ${userMessage(e)} Your earlier request may be what changed it. Check the Approved and Rejected lists before doing anything else.` });
      } else if (code === 'INVALID_STATE_TRANSITION' || status === 404) {
        finish(refund, { tone: 'warning', text: `The ${what} was not changed by this request: ${userMessage(e)} The list has been read again.` });
      } else if (status === 403) {
        finish(refund, { tone: 'error', text: `You cannot decide the ${what}. Someone else must, or your access changed. Nothing was changed.` });
      } else {
        if (sent && outcomeUnknown(e)) setPending((all) => ({ ...all, [refund.id]: attempt }));
        setError(e);
        setReasonError(fieldError(e, 'reason'));
      }
    } finally {
      setBusy(false);
    }
  };

  const unknown = open ? pending[open.refund.id] : undefined;
  const rows = data?.rows ?? [];
  // A decision with no answer whose refund has left the list: it can no longer be retried from a card.
  const gone = view === 'REQUESTED' && page === 1 && data && !loading ? Object.keys(pending).filter((id) => !rows.some((r) => r.id === id)) : [];

  return (
    <>
      <PageHeader title="Refunds" description="Refunds for cancellations and missed visits, and money set aside for Finance, are returned only after you approve them. Oldest first." />

      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
        {gone.length > 0 ? <Notice tone="warning">A decision with no answer ({gone.map((id) => id.slice(-6)).join(', ')}) is not on this page. It may be on another page or already decided; check the other statuses.</Notice> : null}
        {actions.unanswered}
      </div>

      {needsReview && view !== 'needs_review' ? (
        <Notice tone="warning">
          <p>{needsReview === 1 ? '1 refund needs review.' : `${needsReview} refunds need review.`}</p>
          <div className="row-actions"><Button variant="secondary" onClick={() => show('needs_review')}>Show refunds that need review</Button></div>
        </Notice>
      ) : null}
      {wanted && view === 'needs_review' && data && !loading && !rows.some((r) => r.id === wanted) ? (
        <Notice tone="info">The refund from your notification is not on this page. It may already be settled, or be on another page.</Notice>
      ) : null}

      <div className="filters">
        <SelectField label="Show" value={view} onChange={(e) => show(e.target.value as View)}>
          <option value="needs_review">{needsReview === undefined ? 'Needs review' : `Needs review (${needsReview})`}</option>
          {Object.entries(STATUS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
          <option value="outside_books">Differs from the provider&apos;s statement</option>
        </SelectField>
        <Button variant="secondary" onClick={reload} loading={loading && Boolean(data)}>Refresh</Button>
      </div>

      {loading && !data ? <StateMessage state="loading" message="Loading refunds" /> : null}
      {loadError ? <StateMessage state="error" message={userMessage(loadError)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!loadError && data && rows.length === 0 ? <StateMessage state="empty" message={view === 'needs_review' || view === 'outside_books' ? EMPTY_TEXT[view] : `No refunds with the status "${STATUS[view].label}".`} /> : null}
        {!loadError ? rows.map((r) => (
          <div key={r.id} id={`refund-${r.id}`} tabIndex={-1}>
            <RefundCard refund={r} pending={pending[r.id]} onDecide={start} actions={actions} />
          </div>
        )) : null}
      </Results>
      {!loadError && data?.meta && (rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="decide-title" onCancel={(e) => { e.preventDefault(); if (!busy) setOpen(null); }}>
        {open ? (
          <form onSubmit={submit} className="stack" noValidate>
            <h2 id="decide-title">{open.decision === 'approve' ? 'Approve' : 'Reject'} this refund?</h2>
            <p>
              {isSetAside(open.refund) ? (
                <>
                  Received <strong>{formatMoney(open.refund.captured_amount)}</strong>, expected {formatMoney(open.refund.expected_amount)} ({ref(open.refund)}).{' '}
                  {open.decision === 'approve'
                    ? `Approving returns all ${formatMoney(open.refund.captured_amount)} that was received. It is refunded only when the payment provider confirms.`
                    : 'This money cannot be dismissed. Rejecting records your reason; the refund is kept in the queue and no money moves.'}
                </>
              ) : (
                <>
                  <strong>{formatMoney(open.refund.amount)}</strong> of {formatMoney(open.refund.captured_amount)} paid{open.refund.refund_percent === null ? '' : `, ${open.refund.refund_percent}% rate`} ({ref(open.refund)}).{' '}
                  {open.decision === 'approve'
                    ? 'Approving sends it to the payment provider. It is refunded only when the provider confirms.'
                    : `Rejecting is final. No money is returned for this ${open.refund.reason_code === 'PATIENT_NO_SHOW' ? 'missed visit' : 'cancellation'}.`}
                </>
              )}
            </p>
            {unknown ? (
              <Notice tone="warning">
                We do not know if your decision went through. Trying again sends the same request, so it cannot be decided twice.
              </Notice>
            ) : null}
            {error && !reasonError && !(unknown && serverFailed(error)) ? <Notice tone="error">{failure(error)}</Notice> : null}
            <TextField
              label="Reason" hint={isSetAside(open.refund) && open.decision === 'reject' ? 'Saved as a note on this refund and in the audit log. The patient does not see it.' : 'Kept in the audit log. The patient does not see it.'} maxLength={500} required
              value={reason} readOnly={Boolean(unknown) || busy} error={reasonError} onChange={(e) => setReason(e.target.value)}
            />
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(null); if (unknown) reload(); }}>{unknown ? 'Close and check' : 'Cancel'}</Button>
              <Button type="submit" variant={open.decision === 'approve' ? 'primary' : 'danger'} loading={busy}>
                {unknown ? 'Try again' : open.decision === 'approve' ? 'Approve refund' : 'Reject refund'}
              </Button>
            </div>
          </form>
        ) : null}
      </dialog>
      {actions.dialog}
    </>
  );
}

function failure(error: unknown): string {
  if (error instanceof Error && error.message === 'step-up') return 'Verification cancelled. Nothing new was sent.';
  if (error instanceof ApiError && error.code === 'DEPENDENCY_UNAVAILABLE') return 'The payment provider is not available. Nothing was decided. Please try again later.';
  if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') return 'Another change to this payment is in progress. Please try again.';
  return userMessage(error);
}

function decided(refund: Refund, what: string): Outcome {
  if (refund.status === 'REQUESTED' && isSetAside(refund)) {
    return { tone: 'warning', text: `The ${what} was kept in the queue. Your reason is saved and no money moved.` };
  }
  switch (refund.status) {
    case 'REJECTED':
      return { tone: 'success', text: `Rejected the ${what}. No money is returned.` };
    case 'SUCCEEDED':
      return { tone: 'success', text: `Approved the ${what}. The payment provider confirmed it.` };
    case 'FAILED':
      return { tone: 'error', text: `Approved the ${what}, but the refund failed. No money has been returned; it needs manual follow-up.` };
    default:
      return { tone: 'success', text: `Approved the ${what}. It is not refunded until the payment provider confirms.` };
  }
}

function RefundCard({ refund, pending, onDecide, actions }: { refund: Refund; pending?: Pending; onDecide: (refund: Refund, decision: Decision) => void; actions: RefundActionsApi }) {
  const money = formatMoney(refund.amount);
  const setAside = isSetAside(refund);
  const zero = hasNoUsableAmount(refund);
  // A rejection of set-aside money leaves it waiting, with the note and the date (D-10d).
  const kept = setAside && refund.status === 'REQUESTED' && Boolean(refund.decision_note);
  const c = refund.cancellation;
  const decidedAt = refund.approved_at ?? refund.rejected_at;
  const why = reviewOf(refund);
  const flaggedOn = refund.needs_review_at ? `${formatDateTime(refund.needs_review_at)} (Manila)` : '';
  // These two are about money already moved, so they come before anything that says none was.
  const overrides = refund.review_reason === 'RETURNED_TWICE' || refund.review_reason === 'REPORTED_AFTER_HANDLED';
  return (
    <Card title={zero ? `Refund with no usable amount (${ref(refund)})` : `${money} refund (${ref(refund)})`}>
      <div className="badges">
        <Badge tone={statusOf(refund).tone}>{statusOf(refund).label}</Badge>
        {refund.needs_review_at ? <Badge tone="error">{why ? `Needs review: ${why.label}` : 'Needs manual review'}</Badge> : null}
      </div>
      {overrides && why ? (
        <Notice tone="error">Flagged on {flaggedOn}. {why.text}</Notice>
      ) : refund.status === 'FAILED' && !refund.handled_outside_at ? (
        <Notice tone="error">
          The payment provider refused this refund. No money has been returned.{' '}
          {refund.available_actions.includes('RESEND') ? 'Two Finance people can send it again, or record a return made another way.'
            : refund.available_actions.includes('MANUAL_RETURN') ? 'It cannot be sent again. Two Finance people can record a return made another way.' : 'Follow it up with the provider.'}
          {why && refund.review_reason !== 'REFUSED' ? ` ${why.text}` : ''}
        </Notice>
      ) : kept ? (
        <Notice tone="warning">
          A rejection was recorded{refund.needs_review_at ? ` on ${formatDateTime(refund.needs_review_at)} (Manila)` : ''}. This money is kept in the queue and has not been returned. Note: {refund.decision_note}
        </Notice>
      ) : refund.needs_review_at && why ? (
        <Notice tone="warning">Flagged on {flaggedOn}. {why.text}</Notice>
      ) : refund.needs_review_at && refund.returned_manually_at ? (
        <Notice tone="warning">Flagged for review on {formatDateTime(refund.needs_review_at)} (Manila), after it was recorded as returned by hand. Check with the payment provider that it did not also return this money.</Notice>
      ) : refund.needs_review_at ? (
        <Notice tone="warning">Automatic processing stopped on {formatDateTime(refund.needs_review_at)}. Check with the payment provider whether the money was returned.</Notice>
      ) : null}
      <dl className="details">
        {setAside ? (
          <>
            <dt>Amount received</dt><dd><strong>{zero ? 'No usable amount reported' : formatMoney(refund.captured_amount)}</strong></dd>
            <dt>Amount expected</dt><dd>{formatMoney(refund.expected_amount)}</dd>
          </>
        ) : (
          <>
            <dt>Refund amount</dt><dd><strong>{money}</strong></dd>
            <dt>Amount paid</dt><dd>{formatMoney(refund.captured_amount)}</dd>
          </>
        )}
        {refund.fee_waiver ? <><dt>Reservation fee waived</dt><dd>{waivedFeeText(refund.fee_waiver)}</dd></> : null}
        {refund.provider_reported ? <><dt>Amount the provider reported</dt><dd>{formatReported(refund.provider_reported)}</dd></> : null}
        {refund.outside_books ? <><dt>Not in MediConnect&apos;s books</dt><dd>{formatReported(refund.outside_books)}</dd></> : null}
        {refund.handled_outside_at ? <><dt>Handled outside MediConnect, recorded</dt><dd>{formatDateTime(refund.handled_outside_at)} (Manila)</dd></> : null}
        {refund.refund_percent !== null ? <><dt>Doctor cancellation refund rate</dt><dd>{refund.refund_percent}%</dd></> : null}
        <dt>Why a refund</dt><dd>{refundWhy(refund)}</dd>
        <dt>Requested</dt><dd>{formatDateTime(refund.requested_at)} (Manila)</dd>
        {c ? (
          <>
            <dt>Cancelled by</dt><dd>{c.cancelled_by ? CANCELLED_BY[c.cancelled_by] : 'Not recorded'}</dd>
            <dt>Cancellation reason</dt><dd>{c.reason ? CANCEL_REASONS[c.reason] : 'Not recorded'}</dd>
            <dt>Cancelled at</dt><dd>{formatDateTime(c.cancelled_at, c.timezone)}</dd>
            <dt>Appointment time</dt><dd>{formatDateTime(c.starts_at, c.timezone)} ({c.timezone})</dd>
            <dt>Policy result</dt><dd>{c.refund_eligibility ? ELIGIBILITY[c.refund_eligibility] : 'Not recorded'}</dd>
          </>
        ) : (
          <><dt>Cancellation</dt><dd>The booking is not cancelled.</dd></>
        )}
        <dt>Appointment ID</dt><dd className="mono">{refund.appointment_id}</dd>
        <dt>Payment ID</dt><dd className="mono">{refund.payment_id}</dd>
        {refund.requested_by ? <><dt>Requested by (account ID)</dt><dd className="mono">{refund.requested_by}</dd></> : null}
        {refund.returned_manually_at ? <><dt>Returned another way, recorded</dt><dd>{formatDateTime(refund.returned_manually_at)} (Manila)</dd></> : null}
        {decidedAt ? <><dt>{refund.rejected_at ? 'Rejected' : 'Approved'}</dt><dd>{formatDateTime(decidedAt)} (Manila)</dd></> : null}
        {refund.decision_note && !kept ? <><dt>Decision reason</dt><dd>{refund.decision_note}</dd></> : null}
      </dl>
      <RefundRequests refund={refund} actions={actions} />
      {refund.status !== 'REQUESTED' ? null : pending ? (
        <>
          <Notice tone="warning">No answer to your decision yet. It may or may not have gone through.</Notice>
          <div className="row-actions">
            <Button variant="secondary" onClick={() => onDecide(refund, pending.decision)}>Try {pending.decision === 'approve' ? 'approval' : 'rejection'} again</Button>
          </div>
        </>
      ) : refund.can_decide ? (
        <div className="row-actions">
          <Button onClick={() => onDecide(refund, 'approve')} aria-label={`Approve ${money} refund (${ref(refund)})`}>Approve</Button>
          <Button variant="danger" onClick={() => onDecide(refund, 'reject')} aria-label={`Reject ${money} refund (${ref(refund)})`}>Reject</Button>
        </div>
      ) : (
        <p className="muted">{whyNotDecidable(refund)}</p>
      )}
    </Card>
  );
}
