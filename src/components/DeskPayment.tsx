'use client';

/**
 * Money at the clinic desk on a self-pay visit: payments taken in parts (booking fees increment 13), and the lawful
 * discount and money given back (increment 14). Amounts are the server's; buttons only where it offers the action.
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, formatDateTime, unwrap } from '@/lib/api';
import { type AppointmentDetail } from '@/lib/appointments';
import { deskPaymentMessage, PAYMENT_METHODS, VIEW_ROLES, type ClinicPayment } from '@/lib/clinic-payments';
import { deskMoneyMessage, DISCOUNT_NAMES, hasMoneyLeft, isBalanceChanged, money, REFUND_REASONS, REFUND_STATES, type DeskRefund, type LawfulDiscount } from '@/lib/desk';
import { outcomeUnknown } from '@/lib/refunds';
import { hasRole, useSession } from '@/lib/session';
import type { useGuardedWrite } from '@/lib/useGuardedWrite';
import { ApproveForm, DiscountForm, PaymentForm, RefundForm, type DeskEntry, type DiscountBody, type PaymentBody, type RefundBody } from './desk-forms';
import { Button, Card, Notice } from './ui';

type Outcome = { tone: 'success' | 'warning' | 'error'; text: string };
type Waiting = NonNullable<AppointmentDetail['desk_refunds']>[number];
type Open =
  | { kind: 'payment' }
  | { kind: 'discount' }
  | { kind: 'refund'; entry: string }
  | { kind: 'approve'; refund: Waiting };

/** What the card says of a request that got no answer, and its retry button, by the kind of request. */
const UNANSWERED: Record<string, { text: string; retry: string }> = {
  'desk-payment': { text: 'We got no answer, so we do not know if your payment record was saved. Check the payments below. Trying again sends the same request, so it cannot be recorded twice.', retry: 'Try recording again' },
  'desk-discount': { text: 'We got no answer, so we do not know if your discount was saved. Check the visit below. Trying again sends the same request, so it cannot be recorded twice.', retry: 'Try recording again' },
  'desk-refund': { text: 'We got no answer, so we do not know if your request was saved. Check the visit below. Trying again sends the same request, so it cannot be asked twice.', retry: 'Try asking again' },
  'desk-approve': { text: 'We got no answer, so we do not know if your approval was saved. Check the visit below. Trying again sends the same request, so it cannot be done twice.', retry: 'Try approving again' },
  'desk-reject': { text: 'We got no answer, so we do not know if your answer was saved. Check the visit below. Trying again sends the same request, so it cannot be done twice.', retry: 'Try that again' },
};

export function DeskPaymentCard({ appointment, write, loading, onChanged }: {
  appointment: AppointmentDetail;
  write: ReturnType<typeof useGuardedWrite>;
  /** The visit is being read again: nothing new is started from figures that may be old. */
  loading: boolean;
  onChanged: () => void;
}) {
  const { account } = useSession();
  const { run, busy, discard, pending } = write;
  const [open, setOpen] = useState<Open | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  /** The waiting request whose Reject or Withdraw is being sent. */
  const [rejecting, setRejecting] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  const [kind = '', subject = ''] = pending?.kind.split(':') ?? [];
  const unanswered = UNANSWERED[kind] ?? null;
  const warn = Boolean(unanswered) && !open;

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    if (outcome || warn) outcomeBox.current?.focus();
  }, [outcome, warn]);

  const entries = appointment.desk_payments ?? [];
  const refunds = appointment.desk_refunds ?? [];
  const discount = appointment.lawful_discount;
  // The server's rest; it sends none for a visit without accepted terms.
  const rest = appointment.due_at_clinic;
  const owes = appointment.status === 'COMPLETED' && Boolean(rest && rest.amount > 0);
  const can = (name: AppointmentDetail['allowed_actions'][number]) => appointment.allowed_actions.includes(name);
  const actions = (['record_clinic_payment', 'record_lawful_discount', 'request_desk_refund', 'approve_desk_refund', 'reject_desk_refund'] as const).filter(can);
  if (appointment.payer_type !== 'SELF_PAY' || (!owes && !entries.length && !refunds.length && !discount && !actions.length && !outcome && !unanswered)) return null;

  const waiting = refunds.filter((r) => r.status === 'REQUESTED');

  const start = (next: Open) => {
    setOutcome(null);
    setOpen(next);
  };

  /**
   * One guarded write of this card. Settled here: success, no answer (the visit is read before anything is sent again)
   * and a definite refusal. Anything else, a changed rest included, is handed back to be shown where it was asked.
   */
  const send = async <B, T>(name: string, body: B, call: (key: string, body: B) => Promise<T>, done: (value: T) => string, refusal = deskMoneyMessage): Promise<unknown> => {
    let sent = false;
    const result = await run(name, body, (key, same) => {
      sent = true;
      return call(key, same);
    });
    if (result.ok) {
      setOpen(null);
      setOutcome({ tone: 'success', text: done(result.value) });
      onChanged();
      return null;
    }
    if (result.skipped) return null;
    const e = result.error;
    if (sent && outcomeUnknown(e)) {
      setOpen(null);
      onChanged();
      return null;
    }
    if (isBalanceChanged(e)) {
      discard();
      return e;
    }
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409)) {
      discard();
      setOpen(null);
      setOutcome({ tone: 'warning', text: `${refusal(e)}${result.retried ? ' Your earlier request may be what changed this. Check the visit below.' : ' Your request changed nothing.'}` });
      onChanged();
      return null;
    }
    return e;
  };

  const path = (id: string, key: string) => ({ params: { path: { id }, header: { 'Idempotency-Key': key } } });
  const pay = (body: PaymentBody) => send(`desk-payment:${appointment.id}`, body,
    async (key, same) => unwrap(await api.POST('/appointments/{id}/clinic-payment', { ...path(appointment.id, key), body: same })) as ClinicPayment,
    (value) => `Recorded ${money(value.amount_collected, value.currency)}.`, deskPaymentMessage);
  const giveDiscount = (body: DiscountBody) => send(`desk-discount:${appointment.id}`, body,
    async (key, same) => unwrap(await api.POST('/appointments/{id}/lawful-discount', { ...path(appointment.id, key), body: same })) as LawfulDiscount,
    (value) => `Recorded a discount of ${money(value.amount, value.currency)}.`);
  const ask = (body: RefundBody) => send(`desk-refund:${appointment.id}`, body,
    async (key, same) => unwrap(await api.POST('/appointments/{id}/desk-refunds', { ...path(appointment.id, key), body: same })) as DeskRefund,
    (value) => `Waiting for approval: give back ${money(value.amount, value.currency)}`);
  const approve = (id: string) => send(`desk-approve:${id}`, {},
    async (key) => unwrap(await api.POST('/clinic-refunds/{id}/approve', path(id, key))) as DeskRefund,
    (value) => `Approved: give back ${money(value.amount, value.currency)}.`);
  const reject = async (id: string) => {
    setOutcome(null);
    setRejecting(id);
    const failed = await send(`desk-reject:${id}`, {},
      async (key) => unwrap(await api.POST('/clinic-refunds/{id}/reject', path(id, key))) as DeskRefund,
      (value) => `Not given back: ${money(value.amount, value.currency)}. The request is closed.`);
    setRejecting(null);
    if (failed) setOutcome({ tone: 'error', text: deskMoneyMessage(failed) });
  };

  /** A form is shown again with what was sent; an answer about a refund is simply sent again. */
  const retry = async () => {
    if (kind === 'desk-payment') return start({ kind: 'payment' });
    if (kind === 'desk-discount') return start({ kind: 'discount' });
    if (kind === 'desk-refund') return start({ kind: 'refund', entry: (pending!.body as RefundBody).clinic_payment_id });
    if (kind === 'desk-reject') return reject(subject);
    setOutcome(null);
    const failed = await approve(subject);
    if (failed) setOutcome({ tone: 'error', text: deskMoneyMessage(failed) });
  };

  const sentBody = <B,>(name: string) => (kind === name ? (pending!.body as B) : null);
  const close = () => {
    setOpen(null);
    if (unanswered) onChanged();
  };
  const form = { appointment, busy, onClose: close, onChanged };

  return (
    <Card title="Payment at the clinic">
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {unanswered ? <Notice tone="warning">{unanswered.text}</Notice> : null}
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>
      {owes && rest ? <p>Still to collect: <strong>{money(rest.amount, rest.currency)}</strong></p> : null}

      {entries.length ? (
        <>
          <ul className="settings-list" aria-label="Recorded payments">
            {entries.map((p) => {
              const said = `${formatDateTime(p.recorded_at, appointment.timezone)}${p.method ? `, ${PAYMENT_METHODS[p.method]}` : ''}`;
              return (
                <li key={p.id} className="assignment">
                  <p>
                    {said}: <strong>{money(p.amount_collected, p.currency)}</strong>
                    {p.reference ? <>. Slip or transaction number: {p.reference}</> : null}
                  </p>
                  {can('request_desk_refund') && !unanswered && hasMoneyLeft(p, refunds) ? (
                    <Button variant="secondary" disabled={loading || busy} aria-label={`Ask for money back: payment of ${money(p.amount_collected, p.currency)}, ${said}`} onClick={() => start({ kind: 'refund', entry: p.id })}>Ask for money back</Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <p className="muted">This is the clinic’s record, not an official receipt.</p>
        </>
      ) : null}

      {discount ? <p>{DISCOUNT_NAMES[discount.kind]}, {formatDateTime(discount.recorded_at, appointment.timezone)}: <strong>{money(discount.amount, discount.currency)}</strong></p> : null}

      {refunds.length ? (
        <ul className="settings-list" aria-label="Money given back">
          {refunds.map((r) => {
            const what = `give back ${money(r.amount, r.currency)}`;
            const asked = formatDateTime(r.requested_at, appointment.timezone);
            const decided = r.decided_at ? formatDateTime(r.decided_at, appointment.timezone) : null;
            // Each row says what this person may do with it: whoever asked is offered Withdraw, never Approve.
            const mayApprove = r.allowed_actions?.includes('approve') ?? false;
            const second = r.allowed_actions?.includes('reject') ? 'Reject' : r.allowed_actions?.includes('withdraw') ? 'Withdraw' : null;
            return (
              <li key={r.id} className="assignment">
                <p>
                  {REFUND_STATES[r.status].label}: <strong>{what}</strong>. {PAYMENT_METHODS[r.method]}. {REFUND_REASONS[r.reason]}. {decided ? `Asked ${asked}, decided ${decided}.` : `Asked ${asked}.`}
                </p>
                {!unanswered && (mayApprove || second) ? (
                  <div className="row-actions">
                    {mayApprove ? <Button disabled={loading || busy} aria-label={`Approve: ${what}, asked ${asked}`} onClick={() => start({ kind: 'approve', refund: r })}>Approve</Button> : null}
                    {second ? <Button variant="secondary" loading={rejecting === r.id && busy} disabled={loading || busy} aria-label={`${second}: ${what}, asked ${asked}`} onClick={() => void reject(r.id)}>{second}</Button> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {unanswered ? (
        <div className="row-actions"><Button loading={busy && !open} disabled={loading} onClick={() => void retry()}>{unanswered.retry}</Button></div>
      ) : can('record_clinic_payment') || can('record_lawful_discount') ? (
        <div className="row-actions">
          {can('record_clinic_payment') ? <Button disabled={loading || busy} onClick={() => start({ kind: 'payment' })}>Record payment</Button> : null}
          {can('record_lawful_discount') ? <Button variant="secondary" disabled={loading || busy} onClick={() => start({ kind: 'discount' })}>Record a discount</Button> : null}
        </div>
      ) : null}
      {(entries.length || discount || waiting.length) && hasRole(account, ...VIEW_ROLES) ? <p><Link href="/clinic-payments">Clinic payments</Link></p> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="desk-dialog-title" onCancel={(e) => { e.preventDefault(); if (!busy) setOpen(null); }}>
        {open?.kind === 'payment' ? <PaymentForm {...form} unanswered={sentBody<PaymentBody>('desk-payment')} send={pay} loading={loading} /> : null}
        {open?.kind === 'discount' ? <DiscountForm {...form} unanswered={sentBody<DiscountBody>('desk-discount')} send={giveDiscount} /> : null}
        {open?.kind === 'refund' ? <RefundForm {...form} unanswered={sentBody<RefundBody>('desk-refund')} send={ask} entry={entries.find((p: DeskEntry) => p.id === open.entry)} /> : null}
        {open?.kind === 'approve' ? <ApproveForm amount={open.refund.amount} currency={open.refund.currency} unanswered={kind === 'desk-approve'} busy={busy} send={() => approve(open.refund.id)} onClose={close} /> : null}
      </dialog>
    </Card>
  );
}
