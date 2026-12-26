'use client';

/**
 * The forms of the "Payment at the clinic" dialog. Each is mounted when its dialog opens, so its fields start fresh;
 * an unanswered request is shown again as it was sent, locked.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { fieldError, formatDateTime } from '@/lib/api';
import { patientName, type AppointmentDetail } from '@/lib/appointments';
import { amountProblem, amountText, deskAmountProblem, deskPaymentMessage, parseAmount, PAYMENT_METHODS, referenceProblem, type PaymentMethod } from '@/lib/clinic-payments';
import { balanceChangedText, DISCOUNT_KINDS, deskMoneyMessage, money, REFUND_REASONS, type DiscountKind, type RefundReason } from '@/lib/desk';
import { Button, Notice, SelectField, TextField } from './ui';

export type PaymentBody = { amount_collected: number; method: PaymentMethod; reference?: string; expected_balance?: number };
export type DiscountBody = { kind: DiscountKind; amount: number; id_checked: true };
export type RefundBody = { clinic_payment_id: string; amount: number; method: PaymentMethod; reason: RefundReason };
export type DeskEntry = NonNullable<AppointmentDetail['desk_payments']>[number];

/** What a form asked to be sent came to: an error to show in it, or nothing (the card says the rest). */
export type Send<B> = (body: B) => Promise<unknown>;

interface FormProps<B> {
  appointment: AppointmentDetail;
  /** The body of a request of this kind that got no answer. */
  unanswered: B | null;
  busy: boolean;
  send: Send<B>;
  onClose: () => void;
  onChanged: () => void;
}

const UNSURE = 'We do not know if your request went through. Trying again sends the same request, so it cannot be done twice.';

function Actions({ busy, unanswered, confirm, disabled, onClose }: { busy: boolean; unanswered: boolean; confirm: string; disabled?: boolean; onClose: () => void }) {
  return (
    <div className="dialog__actions">
      <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{unanswered ? 'Close and check' : 'Cancel'}</Button>
      <Button type="submit" loading={busy} disabled={disabled}>{unanswered ? 'Try again' : confirm}</Button>
    </div>
  );
}

function VisitLine({ appointment, children }: { appointment: AppointmentDetail; children?: ReactNode }) {
  return (
    <>
      <p>Visit <strong>{appointment.reference_code}</strong>, {patientName(appointment)}, {formatDateTime(appointment.starts_at, appointment.timezone)}.</p>
      {children}
    </>
  );
}

/** `loading`: the visit is being read again, so its figures may be old. */
export function PaymentForm({ appointment, unanswered, busy, send, onClose, onChanged, loading }: FormProps<PaymentBody> & { loading: boolean }) {
  const rest = appointment.due_at_clinic;
  const currency = rest?.currency ?? appointment.fee.currency;
  const [amount, setAmount] = useState(rest ? amountText(rest.amount) : '');
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [reference, setReference] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<{ amount?: string; method?: string; reference?: string }>({});
  /** The visit as it was when the server said the rest had changed: the new rest is said only from a later read. */
  const [staleAt, setStaleAt] = useState<AppointmentDetail | null>(null);
  const reread = staleAt !== null && staleAt !== appointment && !loading;
  const collected = parseAmount(amount);
  const owes = appointment.status === 'COMPLETED' && Boolean(rest && rest.amount > 0);
  const locked = Boolean(unanswered) || busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let body = unanswered;
    if (!body) {
      const found = {
        amount: deskAmountProblem(amount, rest?.amount ?? 0),
        method: method ? undefined : 'Say how it was paid.',
        reference: referenceProblem(reference),
      };
      if (found.amount || found.method || found.reference) return setProblems(found);
      body = { amount_collected: collected!, method: method as PaymentMethod, ...(reference.trim() ? { reference: reference.trim() } : {}), ...(rest ? { expected_balance: rest.amount } : {}) };
    }
    setError(null);
    setProblems({});
    setStaleAt(null);
    const failed = await send(body);
    if (!failed) return;
    if ((failed as { reasonCode?: string }).reasonCode === 'balance_changed') {
      setAmount('');
      setMethod('');
      setReference('');
      setStaleAt(appointment);
      onChanged();
      return;
    }
    const refused = { amount: fieldError(failed, 'amount_collected'), method: fieldError(failed, 'method'), reference: fieldError(failed, 'reference') };
    setProblems(refused);
    setError(failed);
    // Somebody else may have recorded a part meanwhile: show the new rest.
    if (refused.amount) onChanged();
  };

  return (
    <form onSubmit={submit} className="stack" noValidate>
      <h2 id="desk-dialog-title">Record payment</h2>
      <VisitLine appointment={appointment}>
        {owes && rest && (!staleAt || reread) ? <p>Still to collect: <strong>{money(rest.amount, currency)}</strong></p> : null}
      </VisitLine>
      {unanswered ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be recorded twice.</Notice> : null}
      {reread && rest ? <Notice tone="warning">{balanceChangedText(money(rest.amount, currency))}</Notice> : null}
      {error && !problems.amount && !problems.method && !problems.reference ? <Notice tone="error">{deskPaymentMessage(error)}</Notice> : null}
      <TextField label="Amount collected" inputMode="decimal" required autoComplete="off" value={unanswered ? amountText(unanswered.amount_collected) : amount} readOnly={locked} error={problems.amount} onChange={(e) => { setAmount(e.target.value); setProblems({}); }} />
      <SelectField label="How it was paid" required value={unanswered ? unanswered.method : method} disabled={locked} error={problems.method} onChange={(e) => { setMethod(e.target.value as PaymentMethod); setProblems({}); }}>
        <option value="">Choose how</option>
        {Object.entries(PAYMENT_METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <TextField label="Slip or transaction number (optional)" hint="No names or health details." autoComplete="off" value={unanswered ? unanswered.reference ?? '' : reference} readOnly={locked} error={problems.reference} onChange={(e) => { setReference(e.target.value); setProblems({}); }} />
      <p role="status">{!unanswered && !deskAmountProblem(amount, rest?.amount ?? 0) ? `You are recording ${money(collected!, currency)}.` : ''}</p>
      <p className="muted">A part-payment is possible. The rest stays due.</p>
      <p className="muted">Your clinic cannot undo this. Only MediConnect Finance can correct it later.</p>
      <Actions busy={busy} unanswered={Boolean(unanswered)} confirm="Record payment" disabled={staleAt !== null && (!reread || !appointment.allowed_actions.includes('record_clinic_payment'))} onClose={onClose} />
    </form>
  );
}

export function DiscountForm({ appointment, unanswered, busy, send, onClose, onChanged }: FormProps<DiscountBody>) {
  const rest = appointment.due_at_clinic;
  const [kind, setKind] = useState<DiscountKind | ''>('');
  const [amount, setAmount] = useState('');
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<{ kind?: string; amount?: string; checked?: string }>({});
  const locked = Boolean(unanswered) || busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let body = unanswered;
    if (!body) {
      const value = parseAmount(amount);
      const found = {
        kind: kind ? undefined : 'Choose the kind of discount.',
        amount: value === null ? amountProblem(amount) : value <= 0 ? 'Enter the amount of the discount.' : value > (rest?.amount ?? 0) ? 'Record no more than is still due.' : undefined,
        checked: checked ? undefined : 'Check the ID before you record the discount.',
      };
      if (found.kind || found.amount || found.checked) return setProblems(found);
      body = { kind: kind as DiscountKind, amount: value!, id_checked: true };
    }
    setError(null);
    setProblems({});
    const failed = await send(body);
    if (!failed) return;
    const refused = { kind: fieldError(failed, 'kind'), amount: fieldError(failed, 'amount'), checked: fieldError(failed, 'id_checked') };
    setProblems(refused);
    setError(failed);
    if (refused.amount) onChanged();
  };

  return (
    <form onSubmit={submit} className="stack" noValidate>
      <h2 id="desk-dialog-title">Record a discount</h2>
      <VisitLine appointment={appointment}>
        {rest ? <p>Still to collect: <strong>{money(rest.amount, rest.currency)}</strong></p> : null}
      </VisitLine>
      {unanswered ? <Notice tone="warning">{UNSURE}</Notice> : null}
      {error && !problems.kind && !problems.amount && !problems.checked ? <Notice tone="error">{deskMoneyMessage(error)}</Notice> : null}
      <SelectField label="Kind of discount" required value={unanswered ? unanswered.kind : kind} disabled={locked} error={problems.kind} onChange={(e) => { setKind(e.target.value as DiscountKind); setProblems({}); }}>
        <option value="">Choose the kind</option>
        {Object.entries(DISCOUNT_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <TextField label="Discount amount" hint="The amount you worked out. MediConnect does not calculate it." inputMode="decimal" required autoComplete="off" value={unanswered ? amountText(unanswered.amount) : amount} readOnly={locked} error={problems.amount} onChange={(e) => { setAmount(e.target.value); setProblems({}); }} />
      <div className="field">
        <label className="check">
          <input type="checkbox" required checked={unanswered ? true : checked} disabled={locked} aria-invalid={problems.checked ? true : undefined}
            aria-describedby={problems.checked ? 'desk-id-error desk-id-hint' : 'desk-id-hint'} onChange={(e) => { setChecked(e.target.checked); setProblems({}); }} />
          I checked the ID.
        </label>
        {problems.checked ? <p id="desk-id-error" className="field__error" role="alert">{problems.checked}</p> : null}
        <p id="desk-id-hint" className="field__hint">Do not write the ID number anywhere here.</p>
      </div>
      <p className="muted">A discount is not a payment. Your clinic cannot undo this. Only MediConnect Finance can correct it later.</p>
      <Actions busy={busy} unanswered={Boolean(unanswered)} confirm="Record discount" onClose={onClose} />
    </form>
  );
}

export function RefundForm({ appointment, entry, unanswered, busy, send, onClose, onChanged }: FormProps<RefundBody> & { entry: DeskEntry | undefined }) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<PaymentMethod | ''>('');
  const [reason, setReason] = useState<RefundReason | ''>('');
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<{ amount?: string; method?: string; reason?: string }>({});
  const locked = Boolean(unanswered) || busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    let body = unanswered;
    if (!body) {
      const value = parseAmount(amount);
      const found = {
        amount: value === null ? amountProblem(amount) : value <= 0 ? 'Enter the amount to give back.' : undefined,
        method: method ? undefined : 'Say how it is given back.',
        reason: reason ? undefined : 'Choose a reason.',
      };
      if (found.amount || found.method || found.reason || !entry) return setProblems(found);
      body = { clinic_payment_id: entry.id, amount: value!, method: method as PaymentMethod, reason: reason as RefundReason };
    }
    setError(null);
    setProblems({});
    const failed = await send(body);
    if (!failed) return;
    const refused = { amount: fieldError(failed, 'amount'), method: fieldError(failed, 'method'), reason: fieldError(failed, 'reason') };
    setProblems(refused);
    setError(failed);
    if (refused.amount) onChanged();
  };

  return (
    <form onSubmit={submit} className="stack" noValidate>
      <h2 id="desk-dialog-title">Ask for money back</h2>
      <VisitLine appointment={appointment}>
        {entry ? <p>Payment recorded {formatDateTime(entry.recorded_at, appointment.timezone)}: <strong>{money(entry.amount_collected, entry.currency)}</strong></p> : null}
      </VisitLine>
      {unanswered ? <Notice tone="warning">{UNSURE}</Notice> : null}
      {error && !problems.amount && !problems.method && !problems.reason ? <Notice tone="error">{deskMoneyMessage(error)}</Notice> : null}
      <TextField label="Amount to give back" inputMode="decimal" required autoComplete="off" value={unanswered ? amountText(unanswered.amount) : amount} readOnly={locked} error={problems.amount} onChange={(e) => { setAmount(e.target.value); setProblems({}); }} />
      <SelectField label="How it is given back" required value={unanswered ? unanswered.method : method} disabled={locked} error={problems.method} onChange={(e) => { setMethod(e.target.value as PaymentMethod); setProblems({}); }}>
        <option value="">Choose how</option>
        {Object.entries(PAYMENT_METHODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <SelectField label="Reason" required value={unanswered ? unanswered.reason : reason} disabled={locked} error={problems.reason} onChange={(e) => { setReason(e.target.value as RefundReason); setProblems({}); }}>
        <option value="">Choose a reason</option>
        {Object.entries(REFUND_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </SelectField>
      <p className="muted">A clinic manager who did not ask for this must approve it. Give the money back only after the approval.</p>
      <Actions busy={busy} unanswered={Boolean(unanswered)} confirm="Ask for money back" onClose={onClose} />
    </form>
  );
}

export function ApproveForm({ amount, currency, unanswered, busy, send, onClose }: { amount: number; currency: string; unanswered: boolean; busy: boolean; send: () => Promise<unknown>; onClose: () => void }) {
  const [error, setError] = useState<unknown>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    const failed = await send();
    if (failed) setError(failed);
  };
  return (
    <form onSubmit={submit} className="stack" noValidate>
      <h2 id="desk-dialog-title">Approve giving back {money(amount, currency)}?</h2>
      <p>This records that your clinic gives the money back. MediConnect moves no money. This cannot be undone.</p>
      {unanswered ? <Notice tone="warning">{UNSURE}</Notice> : null}
      {error ? <Notice tone="error">{deskMoneyMessage(error)}</Notice> : null}
      <Actions busy={busy} unanswered={unanswered} confirm="Approve" onClose={onClose} />
    </form>
  );
}
