'use client';

import { useState, type FormEvent } from 'react';
import { Button, Notice, TextField } from '@/components/ui';
import { api, ApiError, prepareWrites, unwrap, userMessage } from '@/lib/api';
import { choiceLabel, exampleRefusal, exampleRequest, type Example } from '@/lib/booking-example';
import type { Draft, DraftErrors, Scope } from '@/lib/booking-settings';
import { formatMoney } from '@/lib/refunds';

/**
 * What a self-pay patient would pay for a sample consultation fee, worked out by the server: for the saved settings, or for the form
 * being edited (`draft`). `stamp` changes when something is saved, so an older answer is not left on screen.
 */
export function BookingExample({ clinicId, scope, name, draft, stamp, extraCharge, onFormErrors }: {
  clinicId: string;
  scope: Scope;
  name: string;
  draft: Draft | null;
  stamp: string;
  /** The saved settings hold a fee on top of the consultation fee, which the server leaves out. */
  extraCharge: boolean;
  onFormErrors: (errors: DraftErrors) => void;
}) {
  const [open, setOpen] = useState(false);
  const [fee, setFee] = useState('');
  const [followUp, setFollowUp] = useState(false);
  const [feeError, setFeeError] = useState<string>();
  const [formWrong, setFormWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<{ asked: string; data?: Example; error?: unknown; refused?: ReturnType<typeof exampleRefusal> } | null>(null);

  const request = exampleRequest(scope, fee, followUp, draft);
  // What an answer is for: it is shown only while this is still what the page holds.
  const asked = JSON.stringify([request.body ?? null, stamp]);
  const shown = answer?.asked === asked ? answer : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const sample = event.currentTarget.querySelector<HTMLInputElement>('input[inputmode="decimal"]');
    if (request.feeError) sample?.focus();
    setFeeError(request.feeError);
    setFormWrong(Boolean(request.errors));
    // Marks the fields the example cannot be asked with, and unmarks them once they are put right.
    if (request.errors || formWrong) onFormErrors(request.errors ?? {});
    if (!request.body) return;
    setBusy(true);
    setAnswer(null);
    try {
      await prepareWrites(); // a read, sent as POST because it carries the form
      const data = unwrap(await api.POST('/clinics/{clinicId}/booking-policies/example', { params: { path: { clinicId } }, body: request.body }));
      setAnswer({ asked, data: data as unknown as Example });
    } catch (error) {
      const refused = error instanceof ApiError && error.status === 422 ? exampleRefusal(error.errors, Boolean(draft)) : undefined;
      if (refused?.fee) {
        setFeeError(refused.fee);
        sample?.focus();
      }
      if (refused && Object.keys(refused.form).length) {
        setFormWrong(true);
        onFormErrors(refused.form);
      }
      setAnswer({ asked, error, refused });
    } finally {
      setBusy(false);
    }
  };

  return (
    // Nothing is drawn while closed: a control hidden in a closed <details> still starts colour fades that never end.
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Example amounts</summary>
      {open ? <form className="stack" aria-label={`Example amounts for ${name}`} onSubmit={submit} noValidate>
        <p className="muted small">See what a self-pay patient would pay {draft ? 'with the changes above, before you save them' : 'with the saved settings'}. Nothing is saved.</p>
        <TextField label="Sample consultation fee (PHP)" inputMode="decimal" value={fee} onChange={(e) => { setFee(e.target.value); setFeeError(undefined); }} error={feeError} />
        <label className="check">
          <input type="checkbox" checked={followUp} onChange={(e) => setFollowUp(e.target.checked)} />
          A returning patient who qualifies for the follow-up rule
        </label>
        <div className="row-actions"><Button type="submit" variant="secondary" loading={busy}>Show example</Button></div>
        {formWrong && (request.errors || Object.keys(shown?.refused?.form ?? {}).length) ? <Notice tone="error">Fix the marked settings above to see an example.</Notice> : null}
        {shown?.error && !shown.refused ? <Notice tone="error">{userMessage(shown.error)}</Notice> : null}
        {shown?.refused?.other ? <Notice tone="error">MediConnect did not accept these settings.</Notice> : null}
        {answer && !shown && !busy ? <p className="muted small" role="status">Something changed since the last example. Show it again.</p> : null}
        {/* There before the answer, so a screen reader reads the amounts when they arrive. */}
        <div role="status" data-testid="example-result">{shown?.data ? <Amounts example={shown.data} extraCharge={extraCharge && !draft} /> : null}</div>
      </form> : null}
    </details>
  );
}

function Amounts({ example, extraCharge }: { example: Example; extraCharge: boolean }) {
  const reduced = example.reservation_fee_reduction.amount > 0;
  return (
    <div className="stack" role="region" aria-label="Example">
      <Notice tone={example.settings_enabled ? 'info' : 'warning'}>
        {example.source === 'PROPOSED' ? 'With your unsaved changes. ' : 'With the saved settings. '}
        {example.settings_enabled
          ? 'MediConnect has switched clinic settings on for bookings.'
          : 'These settings are not in force: bookings do not use them yet, so this is not what a patient pays today.'}
      </Notice>
      <dl className="details">
        <dt>Consultation fee</dt><dd>{formatMoney(example.consultation_fee)}</dd>
        <dt>Reservation fee</dt>
        <dd>
          {formatMoney(example.reservation_fee)}
          {example.reservation_fee.amount > 0 ? <span className="muted"> ({example.reservation_fee_deductible ? 'part of the consultation fee' : 'added to the consultation fee'})</span> : null}
        </dd>
        {reduced ? <><dt>Taken off for a follow-up</dt><dd>{formatMoney(example.reservation_fee_reduction)}</dd></> : null}
        <dt>Total the patient pays</dt><dd>{formatMoney(example.total_due)}</dd>
      </dl>
      {example.payment_options.length === 0 ? <p>Nothing to pay.</p> : (
        <>
          <p className="doc__title">Ways to pay these settings allow</p>
          <ul>
            {example.payment_options.map((o) => (
              <li key={o.choice}>{choiceLabel(o.choice)}: {formatMoney(o.online_due)} online, {formatMoney(o.at_clinic_due)} at the clinic</li>
            ))}
          </ul>
          <p className="muted small">For now, bookings take full payment online only.</p>
        </>
      )}
      {extraCharge ? <p className="muted small">The extra charge set up by MediConnect is not in this example, because bookings cannot charge it yet.</p> : null}
      <p className="muted small">This is an example, not a check that these settings can be saved. HMO visits have no reservation fee.</p>
    </div>
  );
}
