'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, ApiError, formatDateTime, unwrap, userMessage } from '@/lib/api';
import {
  clinicPaymentMessage, MISSING_GROUPS, PAYMENT_METHODS, SHORTFALL_REASONS, VIEWS, VIEW_ROLES, VOID_REASONS, VOID_ROLES,
  type ClinicBalance, type ClinicPayment, type ClinicPaymentRow, type View, type VoidReason,
} from '@/lib/clinic-payments';
import { formatMoney } from '@/lib/refunds';
import { hasRole, useSession } from '@/lib/session';
import { useGuardedWrite } from '@/lib/useGuardedWrite';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
type Outcome = { tone: 'success' | 'warning'; text: string };
type Clinic = ClinicBalance['clinic'];

const metaOf = (result: { data?: unknown }) => (result.data as { meta?: Meta } | undefined)?.meta;

export default function ClinicPayments() {
  const { account } = useSession();
  if (!hasRole(account, ...VIEW_ROLES)) {
    return <StateMessage state="error" message="You do not have permission to view clinic payments." />;
  }
  return <Screen />;
}

function Screen() {
  const { account } = useSession();
  const { run, busy, pending, discard } = useGuardedWrite();
  const [view, setView] = useState<View>('recorded');
  const [clinic, setClinic] = useState<Clinic | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [balancePage, setBalancePage] = useState(1);
  const [voiding, setVoiding] = useState<ClinicPaymentRow | null>(null);
  const [reason, setReason] = useState<VoidReason | ''>('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);

  const badRange = Boolean(from && to && from > to);
  const balances = useLoad(async () => {
    const result = await api.GET('/admin/clinic-payments/balances', { params: { query: { page: balancePage, clinic_id: clinic?.id } } });
    const meta = metaOf(result);
    // A void can remove the only row of the last page: go back to the page that now ends the list.
    if (meta && balancePage > Math.max(1, meta.last_page)) setBalancePage(Math.max(1, meta.last_page));
    return { rows: unwrap(result) as ClinicBalance[], meta };
  }, [balancePage, clinic?.id]);
  const list = useLoad(async () => {
    if (badRange) return null;
    const result = await api.GET('/admin/clinic-payments', { params: { query: { view, page, per_page: 25, clinic_id: clinic?.id, from: from || undefined, to: to || undefined } } });
    return { view, rows: unwrap(result) as ClinicPaymentRow[], meta: metaOf(result) };
  }, [view, page, clinic?.id, from, to]);

  useEffect(() => {
    if (voiding && !dialog.current?.open) dialog.current?.showModal();
    if (!voiding && dialog.current?.open) dialog.current.close();
  }, [voiding]);
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const reset = () => { setPage(1); setOutcome(null); };
  const only = (next: Clinic | null) => { setClinic(next); setBalancePage(1); reset(); };

  const refresh = () => { list.reload(); balances.reload(); };
  const settle = (result: Outcome) => {
    discard();
    setVoiding(null);
    setOutcome(result);
    refresh();
  };

  const startVoid = (row: ClinicPaymentRow) => {
    setReason('');
    setReasonMissing(false);
    setError(null);
    setOutcome(null);
    setVoiding(row);
  };

  const unknown = voiding?.payment && pending?.kind === `void:${voiding.payment.id}`;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const payment = voiding?.payment;
    if (!voiding || !payment) return;
    // An unanswered attempt's reason is repeated only for the record it was made for.
    const chosen = unknown ? (pending.body as { reason: VoidReason }).reason : reason;
    if (!chosen) return setReasonMissing(true);
    setError(null);
    const result = await run(`void:${payment.id}`, { reason: chosen }, async (key, body) =>
      unwrap(await api.POST('/admin/clinic-payments/{id}/void', { params: { path: { id: payment.id }, header: { 'Idempotency-Key': key } }, body })) as ClinicPayment);
    if (result.ok) return settle({ tone: 'success', text: `Voided the record for visit ${voiding.reference_code}. ${payment.kind === 'SELF_PAY' ? 'The clinic can record the payment again.' : 'Its commission is reversed, and the clinic can record the visit again.'}` });
    if (result.skipped) return;
    const e = result.error;
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409) && e.code !== 'IDEMPOTENCY_IN_PROGRESS') {
      return settle({ tone: 'warning', text: `${clinicPaymentMessage(e)}${result.retried ? ' Your earlier request may be what changed this. Check the Voided list.' : ' Your request changed nothing.'}` });
    }
    setError(e);
  };

  const closeVoid = () => {
    setVoiding(null);
    if (unknown) {
      discard();
      refresh();
    }
  };
  const rows = list.data?.view === view ? list.data.rows : null;
  const pastEnd = Boolean(balances.data?.meta && balances.data.meta.page > Math.max(1, balances.data.meta.last_page));
  const mayVoid = hasRole(account, ...VOID_ROLES);

  return (
    <>
      <PageHeader
        title="Clinic payments"
        description="What clinics recorded that patients paid at the desk, for self-pay visits and for HMO visits where coverage was not confirmed, and what self-pay visits still owe there. MediConnect never held this money."
        actions={(
          <div className="row-actions">
            <Link href="/clinic-payments/desk-refunds" className="button-link">Desk refunds</Link>
            <Link href="/clinic-payments/discounts" className="button-link">Discounts</Link>
            <Button variant="secondary" loading={list.loading && Boolean(list.data)} onClick={refresh}>Refresh</Button>
          </div>
        )}
      />

      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>

      <Card title="Commission owed by clinics">
        <p className="muted">Charged on recorded payments for HMO visits and not collected. It is owed to MediConnect and is not money received.</p>
        {(balances.loading && !balances.data) || pastEnd ? <StateMessage state="loading" message="Loading balances" /> : null}
        {balances.error ? <StateMessage state="error" message={userMessage(balances.error)} onRetry={balances.reload} /> : null}
        <Results stale={balances.stale}>
          {!balances.error && !pastEnd && balances.data && balances.data.rows.length === 0 ? <StateMessage state="empty" message={clinic ? 'This clinic owes no commission.' : 'No clinic owes commission.'} /> : null}
          {!balances.error && balances.data && balances.data.rows.length > 0 ? (
            <ul className="settings-list">
              {balances.data.rows.map((b) => (
                <li key={`${b.clinic.id}-${b.currency}`}>
                  <span>{b.clinic.name}: <strong>{b.formatted} owed</strong></span>
                  {clinic ? null : <Button variant="ghost" aria-label={`Show only this clinic: ${b.clinic.name}`} onClick={() => only(b.clinic)}>Show only this clinic</Button>}
                </li>
              ))}
            </ul>
          ) : null}
        </Results>
        {!balances.error && balances.data?.meta && balances.data.meta.last_page > 1 ? <Pagination page={balances.data.meta.page} lastPage={balances.data.meta.last_page} total={balances.data.meta.total} onPage={setBalancePage} busy={balances.stale} /> : null}
      </Card>

      <div className="filters">
        <SelectField label="Show" value={view} onChange={(e) => { setView(e.target.value as View); reset(); }}>
          {Object.entries(VIEWS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        <TextField label="From" type="date" value={from} onChange={(e) => { setFrom(e.target.value); reset(); }} />
        <TextField label="To" type="date" value={to} error={badRange ? 'The end day must be on or after the start day.' : undefined} onChange={(e) => { setTo(e.target.value); reset(); }} />
        <p className="filters__help muted">{VIEWS[view].dates} Manila time, both days included.</p>
      </div>
      {clinic ? (
        <div className="row-actions">
          <Badge tone="info">Only {clinic.name}</Badge>
          <Button variant="ghost" onClick={() => only(null)}>Show all clinics</Button>
        </div>
      ) : null}

      {list.loading && !rows ? <StateMessage state="loading" message="Loading clinic payments" /> : null}
      {list.error ? <StateMessage state="error" message={userMessage(list.error)} onRetry={list.reload} /> : null}
      <Results stale={list.stale && rows !== null}>
        {!list.error && !badRange && rows && rows.length === 0 ? <StateMessage state="empty" message={VIEWS[view].empty} /> : null}
        {!list.error && !badRange ? rows?.map((r) => (
          <Row key={r.payment?.id ?? r.appointment_id} row={r} view={view} linkVisit={hasRole(account, 'CLINIC_MANAGER')} onVoid={mayVoid && view === 'recorded' ? () => startVoid(r) : undefined} onOnly={clinic ? undefined : () => only(r.clinic)} />
        )) : null}
      </Results>
      {!list.error && !badRange && list.data?.meta && rows && (rows.length > 0 || page > 1) ? <Pagination page={list.data.meta.page} lastPage={list.data.meta.last_page} total={list.data.meta.total} onPage={setPage} busy={list.stale} /> : null}

      <dialog ref={dialog} className="dialog" aria-labelledby="void-title" onCancel={(e) => { e.preventDefault(); if (!busy) closeVoid(); }}>
        {voiding?.payment ? (
          <form onSubmit={submit} className="stack" noValidate>
            <h2 id="void-title">Void this record?</h2>
            <p>
              <strong>{formatMoney({ amount: voiding.payment.amount_collected, currency: voiding.payment.currency })}</strong> for visit {voiding.reference_code} at {voiding.clinic.name}.
              {voiding.payment.kind === 'SELF_PAY'
                ? ' The record is kept as voided, and the clinic can record the payment again. No money moves.'
                : ' The record is kept as voided, its commission is reversed, and the clinic can record the visit again. No money moves.'}
            </p>
            {unknown ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
            {error ? <Notice tone="error">{clinicPaymentMessage(error)}</Notice> : null}
            <SelectField label="Reason" value={unknown ? (pending.body as { reason: VoidReason }).reason : reason} disabled={Boolean(unknown) || busy} aria-invalid={reasonMissing ? true : undefined} onChange={(e) => { setReason(e.target.value as VoidReason); setReasonMissing(false); }}>
              <option value="">Choose a reason</option>
              {Object.entries(VOID_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </SelectField>
            {reasonMissing ? <Notice tone="error">Choose a reason.</Notice> : null}
            <div className="dialog__actions">
              <Button type="button" variant="secondary" disabled={busy} onClick={closeVoid}>{unknown ? 'Close and check' : 'Cancel'}</Button>
              <Button type="submit" variant="danger" loading={busy}>{unknown ? 'Try again' : 'Void record'}</Button>
            </div>
          </form>
        ) : null}
      </dialog>
    </>
  );
}

function Row({ row, view, linkVisit, onVoid, onOnly }: { row: ClinicPaymentRow; view: View; linkVisit: boolean; onVoid?: () => void; onOnly?: () => void }) {
  const { payment, currency } = row;
  const money = (amount: number) => formatMoney({ amount, currency });
  // No commission is charged on a self-pay record, so none is named.
  const selfPay = payment?.kind === 'SELF_PAY' || Boolean(row.desk);
  return (
    <Card title={`Visit ${row.reference_code}`}>
      {row.missing_group || selfPay ? (
        <div className="badges">
          {selfPay ? <Badge>Self-pay</Badge> : null}
          {row.missing_group ? <Badge tone="warning">{MISSING_GROUPS[row.missing_group]}</Badge> : null}
        </div>
      ) : null}
      <dl className="details">
        <dt>Clinic</dt><dd>{row.clinic.name}, {row.location.name}</dd>
        <dt>Doctor</dt><dd>{row.doctor.display_name}</dd>
        <dt>Visit time</dt><dd>{formatDateTime(row.starts_at, row.timezone)} ({row.timezone})</dd>
        <dt>Fee at booking</dt><dd>{money(row.fee_amount)}</dd>
        {row.desk ? (
          <>
            <dt>Due at the clinic</dt><dd>{money(row.desk.amount_due)}</dd>
            <dt>Collected by the clinic</dt><dd>{money(row.desk.amount_collected)}</dd>
            {row.desk.not_owed ? <><dt>No longer owed</dt><dd>{money(row.desk.not_owed)}</dd></> : null}
            <dt>Still to collect</dt><dd><strong>{money(row.desk.balance)}</strong></dd>
          </>
        ) : null}
        {payment ? (
          <>
            <dt>Collected by the clinic</dt><dd><strong>{money(payment.amount_collected)}</strong>{payment.shortfall_reason ? ` (${SHORTFALL_REASONS[payment.shortfall_reason]})` : ''}</dd>
            {payment.method ? <><dt>How it was paid</dt><dd>{PAYMENT_METHODS[payment.method]}</dd></> : null}
            {payment.reference ? <><dt>Slip or transaction number</dt><dd>{payment.reference}</dd></> : null}
            {selfPay || payment.commission_amount === undefined ? null : <><dt>{view === 'voided' ? 'Commission reversed' : 'Commission owed'}</dt><dd>{money(payment.commission_amount)}</dd></>}
            <dt>Recorded</dt><dd>{formatDateTime(payment.recorded_at)} (Manila)</dd>
            {payment.voided_at ? <><dt>Voided</dt><dd>{formatDateTime(payment.voided_at)} (Manila){payment.void_reason ? `: ${VOID_REASONS[payment.void_reason]}` : ''}</dd></> : null}
          </>
        ) : null}
      </dl>
      {linkVisit || onVoid || onOnly ? (
        <div className="row-actions">
          {onOnly ? <Button variant="ghost" onClick={onOnly} aria-label={`Show only this clinic: ${row.clinic.name} (from visit ${row.reference_code})`}>Show only this clinic</Button> : null}
          {linkVisit ? <Link href={`/appointments/${row.appointment_id}`} className="button-link" aria-label={`Open visit ${row.reference_code}`}>Open visit</Link> : null}
          {onVoid ? <Button variant="danger" onClick={onVoid} aria-label={`Void record for visit ${row.reference_code}`}>Void record</Button> : null}
        </div>
      ) : null}
    </Card>
  );
}
