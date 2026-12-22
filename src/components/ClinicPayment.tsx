'use client';

/** The desk payment on an HMO visit: what was recorded, and recording it (7C-4). */
import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, fieldError, formatDateTime, unwrap } from '@/lib/api';
import { patientName, type AppointmentDetail } from '@/lib/appointments';
import { amountProblem, amountText, clinicPaymentMessage, parseAmount, SHORTFALL_REASONS, VIEW_ROLES, type ClinicPayment, type ShortfallReason } from '@/lib/clinic-payments';
import { formatMoney } from '@/lib/refunds';
import { hasRole, useSession } from '@/lib/session';
import { useGuardedWrite } from '@/lib/useGuardedWrite';
import { Button, Card, Notice, SelectField, TextField } from './ui';

type Body = { amount_collected: number; shortfall_reason: ShortfallReason | null };
type Outcome = { tone: 'success' | 'warning'; text: string };

const OPEN_VISIT: AppointmentDetail['status'][] = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'INTERRUPTED'];

export function ClinicPaymentCard({ appointment, onChanged }: { appointment: AppointmentDetail; onChanged: () => void }) {
  const { account } = useSession();
  const { run, busy, pending, discard } = useGuardedWrite();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<ShortfallReason | ''>('');
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<{ amount?: string; reason?: string }>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const { fee, coverage, clinic_payment: recorded, status } = appointment;
  // A read that shows the payment settles an unanswered attempt.
  useEffect(() => {
    if (recorded && pending) discard();
  }, [recorded, pending, discard]);
  // The server sends this action, but the published contract's list leaves it out (backend gap, increment-7c4.md).
  const mayRecord = (appointment.allowed_actions as string[]).includes('record_clinic_payment');
  const failedCoverage = coverage?.status === 'REJECTED' || coverage?.status === 'UNAVAILABLE';
  const askToAgree = failedCoverage && !coverage.self_pay_consented && fee.amount > 0 && OPEN_VISIT.includes(status);
  const noAgreement = failedCoverage && !coverage.self_pay_consented && fee.amount > 0 && status === 'COMPLETED';
  if (appointment.payer_type !== 'HMO' || (!mayRecord && !recorded && !askToAgree && !noAgreement && !outcome && !pending)) return null;

  const collected = parseAmount(amount);
  const short = collected !== null && collected < fee.amount;

  const start = () => {
    if (!pending) {
      setAmount(amountText(fee.amount));
      setReason('');
    }
    setError(null);
    setProblems({});
    setOutcome(null);
    setOpen(true);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let body = pending?.body as Body | undefined;
    if (!body) {
      if (collected === null) return setProblems({ amount: amountProblem(amount) });
      if (collected > fee.amount) return setProblems({ amount: 'The patient agreed to the fee shown; record no more than that.' });
      if (short && collected > 0 && !reason) return setProblems({ reason: 'Say why less than the fee was collected.' });
      body = { amount_collected: collected, shortfall_reason: !short ? null : collected === 0 ? 'NOT_COLLECTED' : (reason as ShortfallReason) };
    }
    setError(null);
    setProblems({});
    const result = await run('record', body, async (key, sent) =>
      unwrap(await api.POST('/appointments/{id}/clinic-payment', { params: { path: { id: appointment.id }, header: { 'Idempotency-Key': key } }, body: sent })) as ClinicPayment);
    if (result.ok) {
      const { amount_collected, currency, commission_amount } = result.value;
      setOpen(false);
      setOutcome({ tone: 'success', text: `Recorded ${formatMoney({ amount: amount_collected, currency })}.${commission_amount === undefined ? '' : ` MediConnect commission owed on it: ${formatMoney({ amount: commission_amount, currency })}. Nothing is deducted now.`}` });
      onChanged();
      return;
    }
    if (result.skipped) return;
    const e = result.error;
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409) && e.code !== 'IDEMPOTENCY_IN_PROGRESS') {
      discard();
      setOpen(false);
      setOutcome({ tone: 'warning', text: `${clinicPaymentMessage(e)}${result.retried ? ' Your earlier request may be what changed this. Check the visit below.' : ' Your request changed nothing.'}` });
      onChanged();
      return;
    }
    setProblems({ amount: fieldError(e, 'amount_collected'), reason: fieldError(e, 'shortfall_reason') });
    setError(e);
  };

  return (
    <Card title="Payment at the clinic">
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>
      {recorded ? (
        <p>
          Paid at the clinic: <strong>{formatMoney({ amount: recorded.amount_collected, currency: recorded.currency })}</strong>, recorded {formatDateTime(recorded.recorded_at, appointment.timezone)}.{' '}
          <span className="muted">This is the clinic’s record, not an official receipt.</span>
        </p>
      ) : null}
      {askToAgree ? (
        <Notice tone="warning">
          {coverage?.status === 'UNAVAILABLE'
            ? 'The HMO could not be reached, so coverage is not confirmed. Try the HMO again. If the patient prefers to pay, ask them to agree in the app before you complete the visit. After that, coverage can no longer be recorded.'
            : 'The HMO does not cover this visit. Ask the patient to agree to pay in the app before you complete the visit.'}
        </Notice>
      ) : null}
      {noAgreement ? <p className="muted">The patient has not agreed in the app to pay for this visit, so a payment cannot be recorded.</p> : null}
      {pending ? <Notice tone="warning">No answer to your record yet. It may or may not have been saved.</Notice> : null}
      {mayRecord || pending ? <div className="row-actions"><Button onClick={start}>{pending ? 'Try recording again' : 'Record payment'}</Button></div> : null}
      {recorded && hasRole(account, ...VIEW_ROLES) ? <p><Link href="/clinic-payments">Clinic payments and commission owed</Link></p> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="record-title" onCancel={(e) => { e.preventDefault(); if (!busy) setOpen(false); }}>
        {open ? (
          <form onSubmit={submit} className="stack" noValidate>
            <h2 id="record-title">Record payment</h2>
            <p>Visit <strong>{appointment.reference_code}</strong>, {patientName(appointment)}, {formatDateTime(appointment.starts_at, appointment.timezone)}.</p>
            <p>What the patient paid at the clinic. The fee at booking is <strong>{formatMoney(fee)}</strong>.</p>
            <p className="muted">Your clinic cannot undo this. Only MediConnect Finance can correct it later.</p>
            {hasRole(account, 'CLINIC_MANAGER') && collected !== 0 ? <p className="muted">MediConnect commission applies to this payment. It is added to what your clinic owes. Nothing is deducted now.</p> : null}
            {pending ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be recorded twice.</Notice> : null}
            {error && !problems.amount && !problems.reason ? <Notice tone="error">{clinicPaymentMessage(error)}</Notice> : null}
            <TextField label={`Amount collected (${fee.currency})`} inputMode="decimal" required value={amount} readOnly={Boolean(pending) || busy} error={problems.amount} onChange={(e) => { setAmount(e.target.value); setProblems({}); }} />
            {short && collected > 0 ? (
              <SelectField label="Why less than the fee" value={reason} disabled={Boolean(pending) || busy} aria-invalid={problems.reason ? true : undefined} onChange={(e) => { setReason(e.target.value as ShortfallReason); setProblems({}); }}>
                <option value="">Choose a reason</option>
                {(['LEGAL_DISCOUNT', 'CLINIC_DISCOUNT', 'PARTIAL_PAYMENT'] as const).map((r) => <option key={r} value={r}>{SHORTFALL_REASONS[r]}</option>)}
              </SelectField>
            ) : null}
            {problems.reason ? <Notice tone="error">{problems.reason}</Notice> : null}
            <p role="status">
              {collected === 0 ? 'This records that nothing was collected.' : collected !== null && collected <= fee.amount ? `You are recording ${formatMoney({ amount: collected, currency: fee.currency })}.` : ''}
            </p>
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(false); if (pending) onChanged(); }}>{pending ? 'Close and check' : 'Cancel'}</Button>
              <Button type="submit" loading={busy}>{pending ? 'Try again' : 'Record payment'}</Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </Card>
  );
}
