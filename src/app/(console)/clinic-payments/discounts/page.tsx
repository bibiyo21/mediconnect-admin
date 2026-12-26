'use client';

/** Lawful discounts clinics recorded; Finance voids a wrong one with a fresh step-up (booking fees increment 14). No patient name. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DeskList, RowDetails } from '@/components/desk-list';
import { Badge, Button, Notice, SelectField } from '@/components/ui';
import { api, ApiError, formatDateTime, unwrap, userMessage } from '@/lib/api';
import { VOID_ROLES } from '@/lib/clinic-payments';
import { DISCOUNT_NAMES, DISCOUNT_VOID_REASONS, money, type DiscountVoidReason, type LawfulDiscount, type LawfulDiscountRow } from '@/lib/desk';
import { hasRole, useSession } from '@/lib/session';
import { useGuardedWrite } from '@/lib/useGuardedWrite';

type Outcome = { tone: 'success' | 'warning'; text: string };

export default function Discounts() {
  const { account } = useSession();
  const { run, busy, pending, discard } = useGuardedWrite();
  const [voiding, setVoiding] = useState<LawfulDiscountRow | null>(null);
  const [reason, setReason] = useState<DiscountVoidReason | ''>('');
  const [reasonMissing, setReasonMissing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [version, setVersion] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  const mayVoid = hasRole(account, ...VOID_ROLES);

  useEffect(() => {
    if (voiding && !dialog.current?.open) dialog.current?.showModal();
    if (!voiding && dialog.current?.open) dialog.current.close();
  }, [voiding]);
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const unknown = voiding && pending?.kind === `void-discount:${voiding.discount.id}`;

  const refresh = () => setVersion((v) => v + 1);
  const settle = (result: Outcome) => {
    discard();
    setVoiding(null);
    setOutcome(result);
    refresh();
  };
  const start = (row: LawfulDiscountRow) => {
    setReason('');
    setReasonMissing(false);
    setError(null);
    setOutcome(null);
    setVoiding(row);
  };
  const close = () => {
    setVoiding(null);
    if (unknown) {
      discard();
      refresh();
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!voiding) return;
    const { id } = voiding.discount;
    const chosen = unknown ? (pending.body as { reason: DiscountVoidReason }).reason : reason;
    if (!chosen) return setReasonMissing(true);
    setError(null);
    const result = await run(`void-discount:${id}`, { reason: chosen }, async (key, body) =>
      unwrap(await api.POST('/admin/clinic-discounts/{id}/void', { params: { path: { id }, header: { 'Idempotency-Key': key } }, body })) as LawfulDiscount);
    if (result.ok) return settle({ tone: 'success', text: `Voided the discount for visit ${voiding.reference_code}.` });
    if (result.skipped) return;
    const e = result.error;
    if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 409) && e.code !== 'IDEMPOTENCY_IN_PROGRESS' && e.code !== 'STEP_UP_REQUIRED') {
      const said = e.reasonCode === 'conflict_of_interest' ? e.message : userMessage(e);
      return settle({ tone: 'warning', text: `${said}${result.retried ? ' Your earlier request may be what changed this. Check the list.' : ' Your request changed nothing.'}` });
    }
    setError(e);
  };

  return (
    <DeskList<LawfulDiscountRow>
      title="Discounts"
      description="Lawful discounts clinics recorded for completed self-pay visits. A discount is not a payment."
      empty="No discounts recorded yet."
      loadingText="Loading discounts"
      filter={String(version)}
      above={(
        <div ref={outcomeBox} tabIndex={-1} className="outcome">
          {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
        </div>
      )}
      load={async (query) => {
        const result = await api.GET('/admin/clinic-discounts', { params: { query } });
        return { rows: unwrap(result) as LawfulDiscountRow[], result };
      }}
      rowKey={(r) => r.discount.id}
      after={(
        <dialog ref={dialog} className="dialog" aria-labelledby="void-title" onCancel={(e) => { e.preventDefault(); if (!busy) close(); }}>
          {voiding ? (
            <form onSubmit={submit} className="stack" noValidate>
              <h2 id="void-title">Void discount</h2>
              <p><strong>{money(voiding.discount.amount, voiding.discount.currency)}</strong> for visit {voiding.reference_code} at {voiding.clinic.name}. What is still to collect rises again.</p>
              {unknown ? <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
              {error ? <Notice tone="error">{userMessage(error)}</Notice> : null}
              <SelectField label="Reason" value={unknown ? (pending.body as { reason: DiscountVoidReason }).reason : reason} disabled={Boolean(unknown) || busy} error={reasonMissing ? 'Choose a reason.' : undefined} onChange={(e) => { setReason(e.target.value as DiscountVoidReason); setReasonMissing(false); }}>
                <option value="">Choose a reason</option>
                {Object.entries(DISCOUNT_VOID_REASONS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </SelectField>
              <div className="dialog__actions">
                <Button type="button" variant="secondary" disabled={busy} onClick={close}>{unknown ? 'Close and check' : 'Cancel'}</Button>
                <Button type="submit" variant="danger" loading={busy}>{unknown ? 'Try again' : 'Void discount'}</Button>
              </div>
            </form>
          ) : null}
        </dialog>
      )}
    >
      {(r) => (
        <>
          <div className="badges">{r.discount.voided_at ? <Badge>Voided</Badge> : <Badge tone="success">Recorded</Badge>}</div>
          <RowDetails row={r}>
            <dt>Amount</dt><dd><strong>{money(r.discount.amount, r.discount.currency)}</strong></dd>
            <dt>Kind of discount</dt><dd>{DISCOUNT_NAMES[r.discount.kind]}</dd>
            <dt>Recorded</dt><dd>{formatDateTime(r.discount.recorded_at)} (Manila)</dd>
            {r.discount.voided_at ? <><dt>Voided</dt><dd>{formatDateTime(r.discount.voided_at)} (Manila){r.discount.void_reason ? `: ${DISCOUNT_VOID_REASONS[r.discount.void_reason]}` : ''}</dd></> : null}
          </RowDetails>
          {mayVoid && !r.discount.voided_at ? (
            <div className="row-actions">
              <Button variant="danger" aria-label={`Void discount for visit ${r.reference_code}`} onClick={() => start(r)}>Void discount</Button>
            </div>
          ) : null}
        </>
      )}
    </DeskList>
  );
}
