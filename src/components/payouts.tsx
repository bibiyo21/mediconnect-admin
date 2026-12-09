'use client';

import { useEffect, useRef, type FormEvent, type ReactNode } from 'react';
import { Badge, Button, Notice, TextField } from './ui';
import { formatDateTime } from '@/lib/api';
import { METHODS, short, type PayoutAccount } from '@/lib/payouts';

export interface DialogField {
  label: string;
  hint?: string;
  value: string;
  maxLength?: number;
  error?: string;
  onChange: (value: string) => void;
}

/**
 * A confirmation dialog for one payout write: an optional text field, an optional "I have checked" box,
 * and the unknown-outcome state (locked inputs, "Try again" repeats the same request).
 */
export function ActionDialog({
  open, title, children, field, check, checked, onCheck, checkError, submitLabel, variant = 'primary', busy, unknown, failure, onSubmit, onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  field?: DialogField;
  check?: string;
  checked?: boolean;
  onCheck?: (checked: boolean) => void;
  checkError?: string;
  submitLabel: string;
  variant?: 'primary' | 'danger';
  busy: boolean;
  unknown: boolean;
  failure: { tone: 'warning' | 'error'; text: string } | null;
  onSubmit: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = `${title.replace(/\W+/g, '-').toLowerCase()}-title`;

  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
    if (!open && dialog.current?.open) dialog.current.close();
  }, [open]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) onSubmit();
  };

  return (
    <dialog ref={dialog} className="dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      {open ? (
        <form onSubmit={submit} className="stack" noValidate>
          <h2 id={titleId}>{title}</h2>
          {children}
          {unknown ? (
            <Notice tone="warning">We do not know if your request went through. Trying again sends the same request, so it cannot be done twice.</Notice>
          ) : null}
          {failure ? <Notice tone={failure.tone}>{failure.text}</Notice> : null}
          {field ? (
            <TextField
              label={field.label} hint={field.hint} maxLength={field.maxLength} required autoComplete="off" spellCheck={false}
              value={field.value} readOnly={unknown || busy} error={field.error} onChange={(e) => field.onChange(e.target.value)}
            />
          ) : null}
          {check ? (
            <div className="field">
              <label className="check">
                <input type="checkbox" checked={Boolean(checked)} disabled={unknown || busy} aria-describedby={checkError ? `${titleId}-check-error` : undefined} onChange={(e) => onCheck?.(e.target.checked)} />
                <span>{check}</span>
              </label>
              {checkError ? <p id={`${titleId}-check-error`} className="field__error" role="alert">{checkError}</p> : null}
            </div>
          ) : null}
          <div className="dialog__actions">
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>{unknown ? 'Close and check' : 'Cancel'}</Button>
            <Button type="submit" variant={variant} loading={busy}>{unknown ? 'Try again' : submitLabel}</Button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}

/** The destination as people may see it: method, bank, holder name and last four digits. Never the full number. */
export function AccountDetails({ account }: { account: Pick<PayoutAccount, 'bank_code' | 'account_name' | 'masked_number'> & { method: string } }) {
  return (
    <dl className="details">
      <dt>Type</dt><dd>{METHODS[account.method as PayoutAccount['method']] ?? account.method}</dd>
      <dt>Bank or e-wallet</dt><dd>{account.bank_code}</dd>
      <dt>Holder name</dt><dd>{account.account_name}</dd>
      <dt>Number</dt><dd className="mono">{account.masked_number}</dd>
    </dl>
  );
}

export function VerificationBadge({ status }: { status: PayoutAccount['verification_status'] }) {
  return status === 'VERIFIED' ? <Badge tone="success">Verified by a second person</Badge> : <Badge tone="warning">Not verified yet</Badge>;
}

/** Who and when, by account ID (the console has no name lookup for finance users). */
export function Person({ id, me }: { id: string | null; me: string | undefined }) {
  if (!id) return <>Not recorded</>;
  return <><span className="mono">{short(id)}</span>{id === me ? ' (you)' : ''}</>;
}

export function When({ at }: { at: string | null }) {
  return <>{at ? `${formatDateTime(at)} (Manila)` : '—'}</>;
}
