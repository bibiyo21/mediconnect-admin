'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ClinicPaymentCard } from '@/components/ClinicPayment';
import { DeskPaymentCard } from '@/components/DeskPayment';
import { Badge, Button, Card, Notice, PageHeader, SelectField, StateMessage, TextField } from '@/components/ui';
import { useNow, useWaiting } from '@/components/waiting';
import { AnswerBy } from '@/components/WaitingBookings';
import { api, ApiError, formatDateTime, newIdempotencyKey, prepareWrites, serverNow, unwrap, userMessage } from '@/lib/api';
import { answerRefusal, EXPIRED_TEXT } from '@/lib/approvals';
import { canWaive, expiryText, paidOnlineText, RETURNED_TEXT, WAIVER_REASONS, waivedText, waiverRefusal, type FeeWaiverReason } from '@/lib/booking-fees';
import { addDays, afterAction, APPOINTMENT_STATUS, canComplete, cancelMoneyText, cancelRefusal, cannotCancel, completeRefusalText, manilaToday, noShowRefusalText, offersCancel, PATIENT_CANCEL_REASONS, patientName, STAFF_CANCEL_REASONS, type ActionAfter, type AppointmentDetail, type AppointmentStatus, type CancelReason } from '@/lib/appointments';
import { formatMoney, outcomeUnknown, serverFailed } from '@/lib/refunds';
import { useGuardedWrite } from '@/lib/useGuardedWrite';
import { hasRole, useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

type Action = { kind: 'approve' } | { kind: 'decline' } | { kind: 'waive'; reason: FeeWaiverReason | '' } | { kind: 'propose'; slotId: string; startsAt: string } | { kind: 'withdraw'; proposalId: string; startsAt: string } | { kind: 'check_in' } | { kind: 'cancel'; reason: CancelReason | '' } | { kind: 'no_show' } | { kind: 'complete'; expectedStatus: AppointmentStatus };
/** An action that was sent and got no usable answer. A retry must repeat it exactly. */
type Pending = Action & { key: string };
type Outcome = { tone: 'success' | 'info' | 'warning' | 'error'; text: string; twoStep?: boolean; after?: ActionAfter };

const COPY: Record<Action['kind'], { noun: string; title: string; confirm: string; done: string }> = {
  approve: { noun: 'approval', title: 'Approve this booking?', confirm: 'Approve booking', done: 'Booking approved.' },
  decline: { noun: 'decline', title: 'Decline this booking?', confirm: 'Decline booking', done: 'Booking declined. The time is released.' },
  waive: { noun: 'waiver', title: 'Waive the reservation fee?', confirm: 'Waive fee', done: 'Reservation fee waived.' },
  propose: { noun: 'proposal', title: 'Propose this time?', confirm: 'Send proposal', done: 'Proposal sent.' },
  withdraw: { noun: 'withdrawal', title: 'Withdraw this proposal?', confirm: 'Withdraw proposal', done: 'Proposal withdrawn.' },
  check_in: { noun: 'check-in', title: 'Check in this patient?', confirm: 'Check in', done: 'Patient checked in.' },
  cancel: { noun: 'cancellation', title: 'Cancel this visit?', confirm: 'Cancel visit', done: 'The visit is cancelled.' },
  no_show: { noun: 'no-show', title: 'Mark as no-show?', confirm: 'Mark as no-show', done: 'Marked as no-show.' },
  complete: { noun: 'completion', title: 'Mark this visit completed?', confirm: 'Mark visit completed', done: 'Visit marked completed.' },
};

/** The terms decide and the server opens the request (booking fees increment 10); a booking without terms gets none. */
const NO_SHOW_MONEY = 'If the terms the patient accepted return money for a missed visit, a refund request goes to MediConnect Finance.';
/** A missed visit the clinic had to move keeps nothing (D-22a). */
const NO_SHOW_ALL_BACK = 'All money the patient paid online is asked back.';

/** One appointment: front desk check-in, no-show and cancel, and proposing or withdrawing a new time (D-22b; nothing moves without the patient). */
export default function Appointment() {
  const { id } = useParams<{ id: string }>();
  const { account } = useSession();
  const [open, setOpen] = useState<Action | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // a second click lands before the re-render that disables the button
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [slotsVersion, setSlotsVersion] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  const waiting = useWaiting();
  const [reasonError, setReasonError] = useState<string>();
  /** A cancel that failed, or a waiver the server was too busy for: the same request again has the same key, so it cannot be done twice. */
  const keptKey = useRef<{ of: string; key: string } | null>(null);
  const reasonField = useRef<HTMLDivElement>(null);
  // Held by the page, not the card: an unanswered record keeps its key while the visit cannot be read (the card is then not shown).
  const deskWrite = useGuardedWrite();
  useEffect(() => {
    if (reasonError) reasonField.current?.querySelector('select')?.focus();
  }, [reasonError]);

  const { data, error: loadError, loading, reload } = useLoad(async () => {
    const a = unwrap(await api.GET('/appointments/{id}', { params: { path: { id } } })) as AppointmentDetail;
    // A read that shows the wanted result settles an unanswered attempt.
    setPending((p) => {
      if (!p) return p;
      if ((p.kind === 'approve' || p.kind === 'decline') && a.status !== 'PENDING_CONFIRMATION') {
        if (p.kind === 'approve' && a.status === 'CONFIRMED') setOutcome({ tone: 'success', text: 'Checked: this booking is now confirmed.' });
        else if (p.kind === 'decline' && a.cancellation_reason === 'BOOKING_DECLINED') setOutcome({ tone: 'success', text: 'Checked: this booking is now declined.' });
        else if (a.status === 'EXPIRED') setOutcome({ tone: 'warning', text: EXPIRED_TEXT });
        else setOutcome({ tone: 'info', text: `Checked: this booking was answered or cancelled meanwhile. It is now ${APPOINTMENT_STATUS[a.status].label.toLowerCase()}.` });
        return null;
      }
      if (p.kind === 'waive' && (a.reservation_fee_waived_by_clinic || a.status !== 'PENDING_PAYMENT')) {
        setOutcome(a.reservation_fee_waived_by_clinic
          ? { tone: 'success', text: 'Checked: the reservation fee of this booking is waived.' }
          : { tone: 'info', text: `Checked: the fee was not waived. This booking is now ${APPOINTMENT_STATUS[a.status].label.toLowerCase()}.` });
        return null;
      }
      if (p.kind === 'cancel' && cannotCancel(a.status)) {
        setOutcome(a.status === 'CANCELLED'
          ? { tone: 'success', text: 'Checked: this visit is now cancelled.' }
          : { tone: 'info', text: `Checked: this visit was not cancelled. It is now ${APPOINTMENT_STATUS[a.status].label.toLowerCase()}.` });
        return null;
      }
      const proposal = a.reschedule_proposal;
      if (p.kind === 'propose' && proposal?.starts_at === p.startsAt) {
        setOutcome({ tone: 'success', text: 'Checked: a proposal for that time is now waiting for the patient.' });
        return null;
      }
      if (p.kind === 'withdraw' && proposal?.id !== p.proposalId) {
        setOutcome({ tone: 'success', text: 'Checked: that proposal is no longer open (it was withdrawn, answered or expired).' });
        return null;
      }
      if (p.kind === 'check_in' && a.status === 'CHECKED_IN') {
        setOutcome({ tone: 'success', text: 'Checked: this patient is now checked in.' });
        return null;
      }
      if (p.kind === 'no_show' && a.status === 'NO_SHOW') {
        setOutcome({ tone: 'success', text: 'Checked: this appointment is now marked as no-show.' });
        return null;
      }
      if (p.kind === 'complete' && a.status === 'COMPLETED') {
        setOutcome({ tone: 'success', text: 'Checked: this visit is now completed.' });
        return null;
      }
      return p;
    });
    return a;
  }, [id]);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  // The button that was used may be gone, so focus follows the result.
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const start = (action: Action) => {
    setError(null);
    setReasonError(undefined);
    setOutcome(null);
    setOpen(action);
  };

  /** Reads the appointment and the count again, together. */
  const readAgain = () => {
    reload();
    waiting.refresh();
  };

  /** Settled one way or another: close, say what happened and read the appointment again. */
  const finish = (result: Outcome) => {
    keptKey.current = null;
    setPending(null);
    setOpen(null);
    setOutcome(result);
    setSlotsVersion((v) => v + 1);
    readAgain();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!open || busyRef.current) return;
    if ((open.kind === 'waive' || open.kind === 'cancel') && !pending && !open.reason) return setReasonError('Choose a reason.');
    setReasonError(undefined);
    busyRef.current = true;
    const earlier = pending;
    const request = open.kind === 'waive' || open.kind === 'cancel' ? `${id}:${open.kind}:${open.reason}` : null;
    const same = request && keptKey.current?.of === request ? keptKey.current.key : null;
    const attempt: Pending = earlier ?? { ...open, key: same ?? newIdempotencyKey() };
    const header = { 'Idempotency-Key': attempt.key };
    let sent = false;
    setBusy(true);
    setError(null);
    try {
      await prepareWrites();
      sent = true;
      const path = { params: { path: { id }, header } };
      unwrap(attempt.kind === 'approve'
        ? await api.POST('/appointments/{id}/approve', path)
        : attempt.kind === 'decline'
          ? await api.POST('/appointments/{id}/decline', path)
          : attempt.kind === 'waive'
            ? await api.POST('/appointments/{id}/fee-waiver', { ...path, body: { reason_code: attempt.reason as FeeWaiverReason } })
          : attempt.kind === 'cancel'
            ? await api.POST('/appointments/{id}/cancel', { ...path, body: { reason: attempt.reason as CancelReason } })
          : attempt.kind === 'propose'
        ? await api.POST('/appointments/{id}/reschedule-proposals', { ...path, body: { slot_id: attempt.slotId } })
        : attempt.kind === 'withdraw'
          ? await api.POST('/appointments/{id}/reschedule-proposals/{proposalId}/withdraw', { params: { path: { id, proposalId: attempt.proposalId }, header } })
          : attempt.kind === 'check_in'
            ? await api.POST('/appointments/{id}/check-in', path)
            : attempt.kind === 'complete'
              ? await api.POST('/appointments/{id}/complete', { ...path, body: { expected_status: attempt.expectedStatus } })
              : await api.POST('/appointments/{id}/no-show', path));
      const after: ActionAfter | undefined = data && (attempt.kind === 'approve' || attempt.kind === 'waive' || attempt.kind === 'propose' || attempt.kind === 'withdraw')
        ? { kind: attempt.kind, before: data }
        : undefined;
      const back = attempt.kind === 'decline' && data && paidOnlineText(data) ? ' What was paid online is returned automatically.' : '';
      finish({ tone: 'success', text: `${COPY[attempt.kind].done}${back}`, after });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      const status = e instanceof ApiError ? e.status : null;
      const refused = code === 'INVALID_STATE_TRANSITION' || code === 'SLOT_UNAVAILABLE' || status === 404;
      const changed = attempt.kind === 'complete' ? completeRefusalText(e) : null;
      const unproven = attempt.kind === 'no_show' ? noShowRefusalText(e) : null;
      const answering = attempt.kind === 'approve' || attempt.kind === 'decline' ? attempt.kind : null;
      const answered = answering && data ? answerRefusal(e, { startsAt: data.starts_at, now: serverNow(), retried: Boolean(earlier) })
        : attempt.kind === 'waive' ? waiverRefusal(e, Boolean(earlier))
          : attempt.kind === 'cancel' ? cancelRefusal(e, Boolean(earlier)) : null;
      const invalidReason = (attempt.kind === 'waive' || attempt.kind === 'cancel') && e instanceof ApiError
        ? e.errors[attempt.kind === 'waive' ? 'reason_code' : 'reason']?.[0] : undefined;
      if (request && (attempt.kind === 'cancel' || code === 'CONCURRENT_MODIFICATION')) keptKey.current = { of: request, key: attempt.key };
      if (code === 'IDEMPOTENCY_AUTHORITY_CHANGED' || (earlier && status === 403)) {
        finish({ tone: 'warning', text: 'Your access changed. Your earlier request may have gone through. Check this appointment before doing anything else.' });
      } else if (answered) {
        const unsaid = attempt.kind === 'cancel' && code === 'INVALID_STATE_TRANSITION' && e instanceof ApiError && e.reasonCode !== 'patient_cancel_closed';
        finish(unsaid && data ? { ...answered, after: { kind: 'cancel', before: data, retried: Boolean(earlier) } } : answered);
      } else if (unproven) {
        finish({ tone: 'warning', text: unproven });
      } else if (changed) {
        // The visit is no longer what the page showed: say what it is now and read it again.
        finish({ tone: 'warning', text: earlier ? `${changed} Your earlier request may be what changed this.` : changed });
      } else if (refused) {
        // A server error can follow a saved change, so on a retry the refusal may be caused by our own first try.
        finish({ tone: 'warning', text: earlier
          ? `${userMessage(e)} Your earlier request may be what changed this. Check the appointment below before doing anything else.`
          : `Your request changed nothing: ${userMessage(e)}` });
      } else if (invalidReason) {
        setPending(null);
        setReasonError(invalidReason);
      } else if (status === 403) {
        finish({ tone: 'error', text: 'You are not allowed to do this for this appointment. Nothing was changed.' });
      } else {
        if (sent && outcomeUnknown(e)) setPending(attempt);
        setError(e);
        // The booking is read again before an approval, decline, waiver or cancel can be sent a second time.
        if ((answering || attempt.kind === 'waive' || attempt.kind === 'cancel') && sent && outcomeUnknown(e)) {
          setOpen(null);
          setOutcome({ tone: 'warning', text: `We got no answer from the server. Check the ${attempt.kind === 'cancel' ? 'visit' : 'booking'} below before doing anything else.` });
          readAgain();
        }
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const a = data;
  const proposal = a?.reschedule_proposal ?? null;
  const can = (name: AppointmentDetail['allowed_actions'][number]) => Boolean(a?.allowed_actions.includes(name));
  const when = (iso: string) => formatDateTime(iso, a?.timezone);
  const waits = a?.status === 'PENDING_CONFIRMATION' && Boolean(a.confirm_by);
  const now = useNow(waits, data);
  const paid = a ? paidOnlineText(a) : null;
  const expired = a ? expiryText(a) : null;
  // What the booking is now is said only from a read made after the action: someone else may have changed it meanwhile.
  const said = outcome?.after && a && !loadError && a !== outcome.after.before ? { ...outcome, ...afterAction(outcome.after, outcome.text, a) } : outcome;

  return (
    <>
      <PageHeader
        title={a ? `Appointment ${a.reference_code}` : 'Appointment'}
        actions={<><Link href="/appointments" className="button-link">Back to appointments</Link><Button variant="secondary" onClick={readAgain} loading={loading && Boolean(a)}>Refresh</Button></>}
      />

      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {said ? <Notice tone={said.tone}>{said.text}{said.twoStep ? <> <Link href="/mfa/setup">Set up two-step sign-in</Link></> : null}</Notice> : null}
      </div>

      {loading && !a ? <StateMessage state="loading" message="Loading the appointment" /> : null}
      {loadError ? <StateMessage state="error" message={userMessage(loadError)} onRetry={reload} /> : null}

      {a && !loadError ? (
        <>
          {waits ? (
            <Card title="Waiting for your answer">
              <p><AnswerBy appointment={a} now={now} /></p>
              {paid ? <p>{paid} {RETURNED_TEXT}</p> : null}
              {a.needs_rescheduling ? <Notice tone="warning">This visit needs a new time, because the clinic or doctor changed their schedule. Approving confirms the booking but does not move it.</Notice> : null}
              {can('approve') || can('decline') ? (
                <>
                  <p className="muted">If nobody answers in time, the booking expires and the time is released.</p>
                  {!pending ? (
                    <div className="row-actions">
                      {can('approve') ? <Button disabled={loading} onClick={() => start({ kind: 'approve' })}>Approve</Button> : null}
                      {can('decline') ? <Button variant="danger" disabled={loading} onClick={() => start({ kind: 'decline' })}>Decline</Button> : null}
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="muted">{Date.parse(a.confirm_by!) <= now
                  ? 'The time to answer has passed. The booking expires shortly and the time is released.'
                  : 'Your account cannot answer this booking. The clinic’s staff or the doctor can.'}</p>
              )}
            </Card>
          ) : null}

          {canWaive(a) && !pending ? (
            <Card title="Waiting for the reservation fee">
              <p>It is not confirmed until the reservation fee is paid online.{a.due_online ? ` ${formatMoney(a.due_online)} is to be paid online.` : ''}</p>
              <div><Button variant="secondary" disabled={loading} onClick={() => start({ kind: 'waive', reason: '' })}>Waive reservation fee</Button></div>
            </Card>
          ) : null}

          <Card title="Details">
            <div className="badges">
              <Badge tone={APPOINTMENT_STATUS[a.status].tone}>{APPOINTMENT_STATUS[a.status].label}</Badge>
              {a.needs_rescheduling ? <Badge tone="warning">Needs a new time</Badge> : null}
            </div>
            <dl className="details">
              <dt>Time</dt><dd>{when(a.starts_at)} ({a.timezone})</dd>
              <dt>Patient</dt><dd>{patientName(a)}</dd>
              <dt>Doctor</dt><dd>{a.doctor.display_name}</dd>
              <dt>Service</dt><dd>{a.service.name}</dd>
              <dt>Location</dt><dd>{a.location?.name ?? 'Online'}</dd>
              <dt>Fee at booking</dt><dd>{formatMoney(a.fee)}</dd>
              {a.reservation_fee_waived_by_clinic ? <><dt>Reservation fee</dt><dd>{waivedText(a)}</dd></> : null}
              {expired ? <><dt>Why it expired</dt><dd>{expired}</dd></> : null}
            </dl>
          </Card>

          <ClinicPaymentCard appointment={a} onChanged={reload} />
          <DeskPaymentCard appointment={a} write={deskWrite} loading={loading} onChanged={reload} />
          {hasRole(account, 'CLINIC_MANAGER', 'CLINIC_STAFF') && somethingPaid(a) ? (
            <p><Link href={`/appointments/${a.id}/acknowledgement`} className="button-link">Payment acknowledgement</Link></p>
          ) : null}

          {proposal ? (
            <Card title="Proposed new time">
              <p><Badge tone="warning">Waiting for the patient</Badge></p>
              <dl className="details">
                <dt>Proposed time</dt><dd>{when(proposal.starts_at)} ({a.timezone})</dd>
                <dt>Proposed by</dt><dd>{proposal.proposed_by === 'DOCTOR' ? 'Doctor' : 'Clinic'}</dd>
                <dt>Answer by</dt><dd>{when(proposal.expires_at)}</dd>
              </dl>
              <p className="muted">The appointment has not moved. It moves only if the patient or guardian accepts.</p>
            </Card>
          ) : null}

          {!pending && (can('check_in') || can('no_show') || canComplete(a) || offersCancel(a)) ? (
            <div className="row-actions">
              {canComplete(a) ? <Button disabled={loading} onClick={() => start({ kind: 'complete', expectedStatus: a.status })}>Mark visit completed</Button> : null}
              {can('check_in') ? <Button disabled={loading} onClick={() => start({ kind: 'check_in' })}>Check in</Button> : null}
              {can('no_show') ? <Button variant="danger" disabled={loading} onClick={() => start({ kind: 'no_show' })}>Mark as no-show</Button> : null}
              {offersCancel(a) ? <Button variant="danger" disabled={loading} onClick={() => start({ kind: 'cancel', reason: '' })}>Cancel visit</Button> : null}
            </div>
          ) : null}

          {pending ? (
            <>
              <Notice tone="warning">No answer to your {COPY[pending.kind].noun} yet. It may or may not have gone through.</Notice>
              <div className="row-actions">
                <Button variant="secondary" disabled={loading} onClick={() => start(pending)}>Try {COPY[pending.kind].noun} again</Button>
              </div>
            </>
          ) : proposal && can('withdraw_reschedule') ? (
            <div className="row-actions">
              <Button variant="danger" disabled={loading} onClick={() => start({ kind: 'withdraw', proposalId: proposal.id, startsAt: proposal.starts_at })}>Withdraw proposal</Button>
            </div>
          ) : can('propose_reschedule') ? (
            <ProposeCard appointment={a} version={slotsVersion} disabled={loading} onPropose={(slotId, startsAt) => start({ kind: 'propose', slotId, startsAt })} />
          ) : (
            <p className="muted">A new time cannot be proposed for this appointment from your account.</p>
          )}
        </>
      ) : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="confirm-title" onCancel={(e) => { e.preventDefault(); if (!busy) setOpen(null); }}>
        {open && a ? (
          <form onSubmit={submit} className="stack">
            <h2 id="confirm-title">{COPY[open.kind].title}</h2>
            <p>
              {open.kind === 'waive' ? <>{patientName(a)} has not paid the reservation fee for <strong>{when(a.starts_at)}</strong>. If you waive it:</> : null}
              {open.kind === 'approve' ? <>{patientName(a)} asked for <strong>{when(a.starts_at)}</strong>. The booking becomes confirmed, and they are told the clinic approved it{a.needs_rescheduling ? ', but that the time may have to change. This visit needs a new time, and approving does not move it.' : '.'}</> : null}
              {open.kind === 'decline' ? <>The request of {patientName(a)} for <strong>{when(a.starts_at)}</strong> is cancelled and the time is released. They get this notice: “The clinic did not approve your appointment request. Open the app for details.” No reason is sent. This cannot be undone.{paid ? ' Everything they paid online is returned to them automatically.' : ''}</> : null}
              {open.kind === 'propose' ? <>From {when(a.starts_at)} to <strong>{when(open.startsAt)}</strong>. Nothing moves unless the patient or guardian accepts. The new time is held for up to 24 hours, less if it is soon.</> : null}
              {open.kind === 'withdraw' ? <>The proposed time <strong>{when(open.startsAt)}</strong> is released. The appointment stays at {when(a.starts_at)}.</> : null}
              {open.kind === 'check_in' ? <>{patientName(a)} has arrived for <strong>{when(a.starts_at)}</strong>. This cannot be undone here.</> : null}
              {open.kind === 'no_show' && a.status === 'CHECKED_IN' ? <>{patientName(a)} was checked in for <strong>{when(a.starts_at)}</strong> but left before being seen. The time is released. {a.needs_rescheduling ? NO_SHOW_ALL_BACK : NO_SHOW_MONEY} This cannot be undone here.</> : null}
              {open.kind === 'no_show' && a.status !== 'CHECKED_IN' ? <>{patientName(a)} did not attend <strong>{when(a.starts_at)}</strong>. The time is released. {a.needs_rescheduling ? NO_SHOW_ALL_BACK : NO_SHOW_MONEY} This cannot be undone here.</> : null}
              {open.kind === 'complete' ? <>{patientName(a)} was seen for <strong>{when(a.starts_at)}</strong>. This cannot be undone.</> : null}
              {open.kind === 'cancel' ? <>The visit of {patientName(a)} on <strong>{when(a.starts_at)}</strong> is cancelled and the time is released. The patient is told. This cannot be undone.{can('propose_reschedule') ? ' To keep the visit, propose a new time instead.' : ''}</> : null}
              {(open.kind === 'check_in' || open.kind === 'no_show' || open.kind === 'cancel') && proposal ? <> The open reschedule proposal for <strong>{when(proposal.starts_at)}</strong> is closed too.</> : null}
            </p>
            {open.kind === 'waive' ? (
              <>
                <ul className="plain-list">
                  <li>The visit is confirmed now.</li>
                  <li>The patient pays everything, {formatMoney(a.fee)}, at the clinic. Nothing is paid online.</li>
                  <li>If money still arrives from a payment they started, all of it is returned after Finance approves it.</li>
                  <li>This cannot be withdrawn.</li>
                </ul>
                <div ref={reasonField}>
                  <SelectField label="Reason" value={open.reason} disabled={busy || Boolean(pending)} error={reasonError}
                    onChange={(e) => { setReasonError(undefined); setOpen({ kind: 'waive', reason: e.target.value as FeeWaiverReason | '' }); }}>
                    <option value="">Choose a reason</option>
                    {Object.entries(WAIVER_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </SelectField>
                </div>
              </>
            ) : null}
            {open.kind === 'cancel' ? (
              <>
                <div ref={reasonField}>
                  <SelectField label="Reason" value={open.reason} disabled={busy || Boolean(pending)} error={reasonError}
                    onChange={(e) => { setReasonError(undefined); setError(null); setOpen({ kind: 'cancel', reason: e.target.value as CancelReason | '' }); }}>
                    <option value="">Choose a reason</option>
                    {Object.entries(a.cancels_as_patient ? PATIENT_CANCEL_REASONS : STAFF_CANCEL_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </SelectField>
                </div>
                <p aria-live="polite">{cancelMoneyText(a, open.reason)}</p>
              </>
            ) : null}
            {pending ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
            {error && !(pending && serverFailed(error)) ? <Notice tone="error">{error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION' ? 'Another change is in progress. Please try again.' : userMessage(error)}</Notice> : null}
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(null); if (pending) readAgain(); }}>{pending ? 'Close and check' : open.kind === 'cancel' ? 'Keep visit' : 'Cancel'}</Button>
              <Button type="submit" variant={open.kind === 'no_show' || open.kind === 'decline' || open.kind === 'cancel' ? 'danger' : undefined} loading={busy}>{pending ? 'Try again' : COPY[open.kind].confirm}</Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </>
  );
}

/**
 * Whether the visit may have a payment acknowledgement. An online payment whose amount this account is not shown counts:
 * the page itself says when nothing was paid.
 */
const somethingPaid = (a: AppointmentDetail) => Boolean(a.clinic_payment || a.desk_payments?.length || a.discounted_at_clinic
  || (a.paid_online !== undefined && (a.paid_online === null || a.paid_online.amount > 0)));

const SPAN_DAYS = 14;

/**
 * Open times of the same doctor, service mode and location. Availability carries no fee, so a changed fee is
 * only refused by the server when the proposal is sent.
 */
function ProposeCard({ appointment, version, disabled, onPropose }: { appointment: AppointmentDetail; version: number; disabled: boolean; onPropose: (slotId: string, startsAt: string) => void }) {
  const [from, setFrom] = useState(manilaToday);
  const [day, setDay] = useState('');
  const [slotId, setSlotId] = useState('');
  const { doctor, location, consultation_type, doctor_service_mode_id, starts_at } = appointment;

  const { data, error, loading, reload } = useLoad(async () => {
    const slots = unwrap(await api.GET('/doctors/{doctorId}/availability', { params: { path: { doctorId: doctor.id }, query: {
      from, to: addDays(from, SPAN_DAYS - 1), consultation_type, ...(location ? { clinic_location_id: location.id } : {}),
    } } }));
    return slots.filter((s) => s.doctor_service_mode_id === doctor_service_mode_id && s.starts_at !== starts_at);
  }, [from, version, doctor.id, doctor_service_mode_id, starts_at]);

  const slots = data ?? [];
  const days = [...new Set(slots.map((s) => s.local_date))];
  const shownDay = days.includes(day) ? day : (days[0] ?? '');
  const times = slots.filter((s) => s.local_date === shownDay);
  const chosen = times.find((s) => s.slot_id === slotId);
  const time = (iso: string) => new Intl.DateTimeFormat('en-PH', { timeZone: appointment.timezone, timeStyle: 'short' }).format(new Date(iso));
  const dayLabel = (date: string) => new Intl.DateTimeFormat('en-PH', { timeZone: 'UTC', dateStyle: 'full' }).format(new Date(`${date}T00:00:00Z`));

  return (
    <Card title="Propose a new time">
      <p className="muted">Same doctor, service and fee. For anything else, the booking has to be cancelled and made again.</p>
      <div className="filters">
        <TextField label="Show times from" type="date" value={from} min={manilaToday()} onChange={(e) => { if (e.target.value) { setFrom(e.target.value); setSlotId(''); } }} />
        {!loading && !error && days.length > 0 ? (
          <SelectField label="Day" value={shownDay} onChange={(e) => { setDay(e.target.value); setSlotId(''); }}>
            {days.map((d) => <option key={d} value={d}>{dayLabel(d)}</option>)}
          </SelectField>
        ) : null}
      </div>
      {loading ? <StateMessage state="loading" message="Loading open times" /> : null}
      {!loading && error ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      {!loading && !error && data && days.length === 0 ? <StateMessage state="empty" message={`No open times for this service in the ${SPAN_DAYS} days from this date. Try a later date.`} /> : null}
      {!loading && !error && times.length > 0 ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (chosen) onPropose(chosen.slot_id, chosen.starts_at); }}>
          <fieldset className="checks">
            <legend>Time ({appointment.timezone})</legend>
            {times.map((s) => (
              <label key={s.slot_id} className="check">
                <input type="radio" name="slot" value={s.slot_id} checked={slotId === s.slot_id} onChange={() => setSlotId(s.slot_id)} />
                {time(s.starts_at)}
              </label>
            ))}
          </fieldset>
          <p className="muted">Times can change until the proposal is sent.</p>
          <div className="row-actions"><Button type="submit" disabled={disabled || !chosen}>Review proposal</Button></div>
        </form>
      ) : null}
    </Card>
  );
}
