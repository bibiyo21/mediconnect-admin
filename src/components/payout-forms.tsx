'use client';

import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { ActionDialog, AccountDetails } from './payouts';
import { Button, Notice, SelectField, TextField } from './ui';
import { api, StepUpCancelled, userMessage } from '@/lib/api';
import {
  METHODS, failure, fieldMessage, money, parseMinor, settle, type Failure, type Payout, type PayoutAccount, type PayoutSummary,
} from '@/lib/payouts';
import { useGuardedWrite } from '@/lib/useGuardedWrite';

export type Outcome = { tone: 'success' | 'warning' | 'error'; text: string; href?: string; linkText?: string };

type SetBody = { method: PayoutAccount['method']; bank_code: string; account_name: string; account_number: string; reason: string };

/** A long run of digits in free text is probably an account number: it would be written to the audit log. */
const looksLikeNumber = (text: string) => /\d{8,}/.test(text.replace(/[\s-]/g, ''));

/**
 * Set or replace a doctor's payout account. The number is held in memory only for as long as the request needs:
 * the field is emptied when the form is sent, and a retry after an unknown outcome repeats the same request without showing it.
 */
export function SetAccountForm({ doctorId, hours, onDone }: { doctorId: string; hours: number; onDone: (outcome: Outcome) => void }) {
  const write = useGuardedWrite();
  const [method, setMethod] = useState<PayoutAccount['method']>('BANK');
  const [bank, setBank] = useState('');
  const [holder, setHolder] = useState('');
  const [number, setNumber] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [fail, setFail] = useState<Failure | null>(null);
  const unknown = Boolean(write.pending);
  const locked = unknown || write.busy;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (write.busy) return;
    const found: Record<string, string> = {};
    const digits = number.replace(/[\s-]/g, '');
    if (!unknown) {
      if (!bank.trim()) found.bank_code = 'Enter the bank or e-wallet code.';
      if (holder.trim().length < 2) found.account_name = 'Enter the account holder name.';
      if (!/^\d{8,20}$/.test(digits)) found.account_number = 'Enter 8 to 20 digits. Spaces and dashes are ignored.';
      if (reason.trim().length < 5) found.reason = 'Give a reason of at least 5 characters.';
      else if (looksLikeNumber(reason)) found.reason = 'Do not put an account number in the reason. It is kept in the audit log.';
      if (Object.keys(found).length) { setErrors(found); return; }
    }
    setErrors({});
    setFail(null);
    const body: SetBody = { method, bank_code: bank.trim(), account_name: holder.trim(), account_number: digits, reason: reason.trim() };
    setNumber(''); // the number leaves the form as soon as it is sent
    const result = await write.run('set-account', body, async (key, sent) =>
      settle(await api.PUT('/admin/doctors/{doctorProfileId}/payout-account', { params: { path: { doctorProfileId: doctorId }, header: { 'Idempotency-Key': key } }, body: sent })));
    if (result.ok) {
      setBank(''); setHolder(''); setReason('');
      onDone({ tone: 'success', text: `Saved the payout account ending ${result.value.last4}. It is not verified yet: a different finance user must verify it, and no payout can be made to it for ${hours} hours. The doctor is told it changed.` });
      return;
    }
    if (result.skipped) return;
    if (result.error instanceof StepUpCancelled) {
      setFail({ tone: 'warning', text: result.retried ? 'Verification cancelled. Nothing new was sent. Your earlier request is still held: use Try again.' : 'Verification cancelled. Nothing was sent. Enter the number again to retry.' });
      return;
    }
    const explained = failure(result.error, 'set-account', result.retried);
    if (explained?.stale) { onDone({ tone: explained.tone, text: explained.text }); return; }
    const numberError = fieldMessage(result.error, 'account_number');
    if (numberError) { setErrors({ account_number: `${numberError} Enter the number again.` }); return; }
    const other = fieldMessage(result.error, 'bank_code') ?? fieldMessage(result.error, 'account_name') ?? fieldMessage(result.error, 'reason');
    setFail(explained ?? { tone: 'error', text: `${other ?? userMessage(result.error)}${other ? ' Enter the number again.' : ''}` });
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label="Set or replace the payout account">
      <p className="muted">
        Replacing the account retires the current one. The new one is not verified until a different finance user verifies it, and nothing can be paid to it for {hours} hours.
        You cannot change it while a payout is approved and not yet recorded.
      </p>
      {unknown ? <Notice tone="warning">We do not know if this change was saved. Trying again sends the same request, so it cannot be applied twice. The number is kept for the retry and is not shown.</Notice> : null}
      {fail ? <Notice tone={fail.tone}>{fail.text}</Notice> : null}
      <SelectField label="Type" value={method} disabled={locked} onChange={(e) => setMethod(e.target.value as PayoutAccount['method'])}>
        {(Object.keys(METHODS) as PayoutAccount['method'][]).map((m) => <option key={m} value={m}>{METHODS[m]}</option>)}
      </SelectField>
      <TextField label="Bank or e-wallet code" value={bank} readOnly={locked} error={errors.bank_code} maxLength={40} autoComplete="off" onChange={(e) => setBank(e.target.value)} />
      <TextField label="Account holder name" value={holder} readOnly={locked} error={errors.account_name} maxLength={120} autoComplete="off" onChange={(e) => setHolder(e.target.value)} />
      <TextField
        label="Account number" value={number} readOnly={locked} error={errors.account_number} inputMode="numeric" maxLength={32}
        autoComplete="off" spellCheck={false} placeholder={unknown ? 'Kept for the retry' : undefined}
        hint="8 to 20 digits. It is never shown again; only the last four digits are." onChange={(e) => setNumber(e.target.value)}
      />
      <TextField label="Reason" value={reason} readOnly={locked} error={errors.reason} maxLength={500} autoComplete="off" hint="Kept in the audit log. Do not enter the account number." onChange={(e) => setReason(e.target.value)} />
      <div className="row-actions">
        <Button type="submit" loading={write.busy}>{unknown ? 'Try again' : 'Save account'}</Button>
        {unknown ? <Button type="button" variant="secondary" disabled={write.busy} onClick={() => { write.discard(); setErrors({}); onDone({ tone: 'warning', text: 'Dropped the request with no answer. Check the account above before saving again.' }); }}>Drop request and check</Button> : null}
      </div>
    </form>
  );
}

/** The second person's check: they see the holder name and last four digits of the account they just read, and confirm that account by id. */
export function VerifyDialog({ doctorId, account, onClose, onDone }: { doctorId: string; account: PayoutAccount | null; onClose: () => void; onDone: (outcome: Outcome) => void }) {
  const write = useGuardedWrite();
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [problem, setProblem] = useState<{ field?: string; check?: string }>({});
  const [fail, setFail] = useState<Failure | null>(null);
  const unknown = Boolean(write.pending);

  const submit = async () => {
    if (!account) return;
    if (!unknown) {
      if (reason.trim().length < 5) return setProblem({ field: 'Give a reason of at least 5 characters.' });
      if (!checked) return setProblem({ check: 'Confirm that you checked the holder name and last four digits.' });
    }
    setProblem({});
    setFail(null);
    const result = await write.run('verify', { account_id: account.id, reason: reason.trim() }, async (key, body) =>
      settle(await api.POST('/admin/doctors/{doctorProfileId}/payout-account/verify', { params: { path: { doctorProfileId: doctorId }, header: { 'Idempotency-Key': key } }, body })));
    if (result.ok) {
      onDone({ tone: 'success', text: `Verified the payout account ending ${account.last4}. A payout can now be made to it once the waiting period has passed.` });
      return;
    }
    if (result.skipped) return;
    if (result.error instanceof StepUpCancelled) return setFail({ tone: 'warning', text: 'Verification cancelled. Nothing new was sent.' });
    const explained = failure(result.error, 'verify', result.retried);
    if (explained?.stale) return onDone({ tone: explained.tone, text: explained.text });
    const fieldText = fieldMessage(result.error, 'reason') ?? fieldMessage(result.error, 'account_id');
    if (fieldText) return setProblem({ field: fieldText });
    setFail(explained ?? { tone: 'error', text: userMessage(result.error) });
  };

  return (
    <ActionDialog
      open={account !== null} title="Verify this payout account?" submitLabel="Verify account" busy={write.busy} unknown={unknown} failure={fail}
      field={{ label: 'Reason', hint: 'Kept in the audit log. Do not enter an account number.', maxLength: 500, value: reason, error: problem.field, onChange: setReason }}
      check="I checked the holder name and last four digits against what the doctor or the bank gave me." checked={checked} onCheck={setChecked} checkError={problem.check}
      onSubmit={() => void submit()} onClose={() => { if (write.pending) { write.discard(); onDone({ tone: 'warning', text: 'Dropped the request with no answer. The account has been read again: check it before verifying.' }); return; } onClose(); }}
    >
      {account ? (
        <>
          <p>You see only the holder name and the last four digits. Check them against the doctor&apos;s own details, given to you outside MediConnect. MediConnect does not check them for you.</p>
          <AccountDetails account={account} />
          <p className="muted">If the account is changed after you read it, nothing is verified. Verifying cannot be undone.</p>
        </>
      ) : null}
    </ActionDialog>
  );
}

/** Start a payout. The balance shown is a reading; the server checks it again under a lock and decides. */
export function CreatePayoutForm({ doctorId, summary, onDone, onStale }: { doctorId: string; summary: PayoutSummary; onDone: (outcome: Outcome) => void; onStale: () => void }) {
  const write = useGuardedWrite();
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [fail, setFail] = useState<Failure | null>(null);
  const unknown = Boolean(write.pending);
  const { currency } = summary.withdrawable;
  const minor = parseMinor(amount);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (write.busy) return;
    if (!unknown) {
      if (minor === null) return setError('Enter an amount in pesos, for example 1500 or 1,500.50. Use a comma only for thousands.');
      if (minor < summary.minimum_amount.amount) return setError(`The smallest payout is ${money(summary.minimum_amount)}.`);
      if (minor > summary.withdrawable.amount) return setError(`That is more than the ${money(summary.withdrawable)} that can be paid out now.`);
    }
    setError(undefined);
    setFail(null);
    const result = await write.run('create', { doctor_profile_id: doctorId, amount: minor ?? 0 }, async (key, body) =>
      settle(await api.POST('/admin/payouts', { params: { header: { 'Idempotency-Key': key } }, body })));
    if (result.ok) {
      const created: Payout = result.value;
      setAmount('');
      onDone({ tone: 'success', text: `Created a draft payout of ${money(created.amount)}. The amount is set aside. A different finance user must approve it.`, href: `/payouts/${created.id}`, linkText: `Open payout ${created.id.slice(-6)}` });
      return;
    }
    if (result.skipped) return;
    if (result.error instanceof StepUpCancelled) return setFail({ tone: 'warning', text: 'Verification cancelled. Nothing new was sent.' });
    const field = fieldMessage(result.error, 'amount');
    if (field) { setError(field); onStale(); return; }
    const explained = failure(result.error, 'create', result.retried);
    if (explained?.stale) return onDone({ tone: explained.tone, text: explained.text });
    setFail(explained ?? { tone: 'error', text: userMessage(result.error) });
  };

  return (
    <form className="stack" onSubmit={(e) => void submit(e)} noValidate aria-label="Create a payout">
      <p className="muted">
        Available now: <strong>{money(summary.withdrawable)}</strong>. Smallest payout: <strong>{money(summary.minimum_amount)}</strong>.
        This is the recorded balance as read just now; the server checks it again when you create the payout.
      </p>
      {unknown ? (
        <Notice tone="warning">
          We do not know if the payout was created. Trying again sends the same request, so only one payout can result. You can also <Link href="/payouts">check the payouts list</Link>.
        </Notice>
      ) : null}
      {fail ? <Notice tone={fail.tone}>{fail.text}</Notice> : null}
      <TextField
        label={`Amount (${currency})`} value={amount} readOnly={unknown || write.busy} error={error} inputMode="decimal" autoComplete="off"
        hint={minor !== null ? `Will be recorded as ${money({ amount: minor, currency })}.` : 'Pesos, for example 1500.50. Use a comma only for thousands.'} onChange={(e) => { setAmount(e.target.value); setError(undefined); }}
      />
      <div className="row-actions">
        <Button type="submit" loading={write.busy}>{unknown ? 'Try again' : 'Create payout'}</Button>
        {unknown ? <Button type="button" variant="secondary" disabled={write.busy} onClick={() => { write.discard(); onStale(); }}>Drop request and check</Button> : null}
      </div>
    </form>
  );
}
