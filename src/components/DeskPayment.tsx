'use client';

/** Money taken at the clinic desk on a self-pay visit, in as many parts as it takes (booking fees increment 13). Amounts are the server's. */
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, fieldError, formatDateTime, unwrap } from '@/lib/api';
import { patientName, type AppointmentDetail } from '@/lib/appointments';
import { amountText, deskAmountProblem, deskPaymentMessage, parseAmount, PAYMENT_METHODS, referenceProblem, VIEW_ROLES, type ClinicPayment, type PaymentMethod } from '@/lib/clinic-payments';
import { formatMoney, outcomeUnknown } from '@/lib/refunds';
import { hasRole, useSession } from '@/lib/session';
import type { useGuardedWrite } from '@/lib/useGuardedWrite';
import { Button, Card, Notice, SelectField, TextField } from './ui';

type Body = { amount_collected: number; method: PaymentMethod; reference?: string };
type Outcome = { tone: 'success' | 'warning'; text: string };
type Problems = { amount?: string; method?: string; reference?: string };

export function DeskPaymentCard({ appointment, write, loading, onChanged }: {
  appointment: AppointmentDetail;
  write: ReturnType<typeof useGuardedWrite>;
  /** The visit is being read again: nothing new is started from figures that may be old. */
  loading: boolean;
  onChanged: () => void;
}) {
  const { account } = useSession();
  const { run, busy, discard } = write;
  const kind = `desk-payment:${appointment.id}`;
  const unanswered = write.pending?.kind === kind ? (write.pending.body as Body) : null;
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<Problems>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  const warn = Boolean(unanswered) && !open;

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    if (outcome || warn) outcomeBox.current?.focus();
  }, [outcome, warn]);

  const entries = appointment.desk_payments ?? [];
  // The server's rest; it sends none for a visit without accepted terms.
  const rest = appointment.due_at_clinic;
  const owes = appointment.status === 'COMPLETED' && Boolean(rest && rest.amount > 0);
  const mayRecord = appointment.allowed_actions.includes('record_clinic_payment');
  if (appointment.payer_type !== 'SELF_PAY' || (!owes && !entries.length && !mayRecord && !outcome && !unanswered)) return null;

  const currency = rest?.currency ?? appointment.fee.currency;
  const collected = parseAmount(amount);

  const start = () => {
    if (!unanswered) {
      setAmount(rest ? amountText(rest.amount) : '');
      setMethod('');
      setReference('');
    }
    setError(null);
    setProblems({});
    setOutcome(null);
    setOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let body = unanswered ?? undefined;
    if (!body) {
      const found: Problems = {
        amount: deskAmountProblem(amount, rest?.amount ?? 0),
        method: method ? undefined : 'Say how it was paid.',
        reference: referenceProblem(reference),
      };
      if (found.amount || found.method || found.reference) return setProblems(found);
      body = { amount_collected: collected!, method: method as PaymentMethod, ...(reference.trim() ? { reference: reference.trim() } : {}) };
    }
    setError(null);
    setProblems({});
    let sent = false;
    const result = await run(kind, body, async (key, same) => {
      sent = true;
      return unwrap(await api.POST('/appointments/{id}/clinic-payment', { params: { path: { id: appointment.id }, header: { 'Idempotency-Key': key } }, body: same })) as ClinicPayment;
    });
    if (result.ok) {
      setOpen(false);
      setOutcome({ tone: 'success', text: `Recorded ${formatMoney({ amount: result.value.amount_collected, currency: result.value.currency })}.` });
      onChanged();
      return;
    }
    if (result.skipped) return;
    const e = result.error;
    // No answer: show what the server has before anything is sent again.
    if (sent && outcomeUnknown(e)) {
      setOpen(false);
      onChanged();
      return;
    }
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409)) {
      discard();
      setOpen(false);
      setOutcome({ tone: 'warning', text: `${deskPaymentMessage(e)}${result.retried ? ' Your earlier request may be what changed this. Check the visit below.' : ' Your request changed nothing.'}` });
      onChanged();
      return;
    }
    const refused = { amount: fieldError(e, 'amount_collected'), method: fieldError(e, 'method'), reference: fieldError(e, 'reference') };
    setProblems(refused);
    setError(e);
    // Somebody else may have recorded a part meanwhile: show the new rest.
    if (refused.amount) onChanged();
  };

  const locked = Boolean(unanswered) || busy;
  const shownMethod = unanswered ? unanswered.method : method;

  return (
    <Card title="Payment at the clinic">
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {unanswered ? (
          <Notice tone="warning">We got no answer, so we do not know if your payment record was saved. Check the payments below. Trying again sends the same request, so it cannot be recorded twice.</Notice>
        ) : outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>
      {owes && rest ? <p>Still to collect: <strong>{formatMoney(rest)}</strong></p> : null}
      {entries.length ? (
        <>
          <ul className="settings-list" aria-label="Recorded payments">
            {entries.map((p) => (
              <li key={p.id}>
                <p>
                  {formatDateTime(p.recorded_at, appointment.timezone)}{p.method ? `, ${PAYMENT_METHODS[p.method]}` : ''}: <strong>{formatMoney({ amount: p.amount_collected, currency: p.currency })}</strong>
                  {p.reference ? <>. Slip or transaction number: {p.reference}</> : null}
                </p>
              </li>
            ))}
          </ul>
          <p className="muted">This is the clinic’s record, not an official receipt.</p>
        </>
      ) : null}
      {mayRecord || unanswered ? <div className="row-actions"><Button disabled={loading} onClick={start}>{unanswered ? 'Try recording again' : 'Record payment'}</Button></div> : null}
      {entries.length && hasRole(account, ...VIEW_ROLES) ? <p><Link href="/clinic-payments">Clinic payments</Link></p> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="desk-record-title" onCancel={(e) => { e.preventDefault(); if (!busy) setOpen(false); }}>
        {open ? (
          <form onSubmit={submit} className="stack" noValidate>
            <h2 id="desk-record-title">Record payment</h2>
            <p>Visit <strong>{appointment.reference_code}</strong>, {patientName(appointment)}, {formatDateTime(appointment.starts_at, appointment.timezone)}.</p>
            {owes && rest ? <p>Still to collect: <strong>{formatMoney(rest)}</strong></p> : null}
            {unanswered ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be recorded twice.</Notice> : null}
            {error && !problems.amount && !problems.method && !problems.reference ? <Notice tone="error">{deskPaymentMessage(error)}</Notice> : null}
            <TextField label="Amount collected" inputMode="decimal" required autoComplete="off" value={unanswered ? amountText(unanswered.amount_collected) : amount} readOnly={locked} error={problems.amount} onChange={(e) => { setAmount(e.target.value); setProblems({}); }} />
            <SelectField label="How it was paid" required value={shownMethod} disabled={locked} error={problems.method} onChange={(e) => { setMethod(e.target.value as PaymentMethod); setProblems({}); }}>
              <option value="">Choose how</option>
              {Object.entries(PAYMENT_METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </SelectField>
            <TextField label="Slip or transaction number (optional)" hint="No names or health details." autoComplete="off" value={unanswered ? unanswered.reference ?? '' : reference} readOnly={locked} error={problems.reference} onChange={(e) => { setReference(e.target.value); setProblems({}); }} />
            <p role="status">{!unanswered && !deskAmountProblem(amount, rest?.amount ?? 0) ? `You are recording ${formatMoney({ amount: collected!, currency })}.` : ''}</p>
            <p className="muted">A part-payment is possible. The rest stays due.</p>
            <p className="muted">Your clinic cannot undo this. Only MediConnect Finance can correct it later.</p>
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(false); if (unanswered) onChanged(); }}>{unanswered ? 'Close and check' : 'Cancel'}</Button>
              <Button type="submit" loading={busy}>{unanswered ? 'Try again' : 'Record payment'}</Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </Card>
  );
}
