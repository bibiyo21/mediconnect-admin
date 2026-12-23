'use client';

/** A Super Admin resets the two-step verification of a staff member who lost it (POST /admin/users/{id}/mfa-reset). */
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { Button, Card, Notice, TextField } from '@/components/ui';
import { api, ApiError, fieldError, StepUpCancelled, unwrap, userMessage, type AdminUser } from '@/lib/api';
import { useGuardedWrite } from '@/lib/useGuardedWrite';

type Done = 'RESET' | 'PENDING_SECOND_APPROVAL';
type Answer = { status: Done; setup_url?: string | null };

/** Only a web address is linked; anything else counts as no address. */
function webAddress(value: string | null | undefined): string | null {
  try {
    return value && ['http:', 'https:'].includes(new URL(value).protocol) ? value : null;
  } catch {
    return null;
  }
}

export function StaffMfaReset({ user, onReset }: { user: AdminUser; onReset: () => void }) {
  const write = useGuardedWrite();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [setupUrl, setSetupUrl] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const unknown = write.pending !== null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setDone(null);
    setWarning(null);
    const result = await write.run('mfa-reset', { reason: reason.trim() }, async (key, body) =>
      unwrap(await api.POST('/admin/users/{userId}/mfa-reset', { params: { path: { userId: user.id }, header: { 'Idempotency-Key': key } }, body })) as unknown as Answer);
    if (result.ok) {
      setReason('');
      setDone(result.value.status);
      setSetupUrl(webAddress(result.value.setup_url));
      if (result.value.status === 'RESET') onReset();
      return;
    }
    if (result.skipped) return;
    if (result.retried && result.error instanceof ApiError && result.error.code === 'INVALID_STATE_TRANSITION') {
      setWarning(`${userMessage(result.error)} Your earlier try may have done this. Check the account and the Approvals page before trying again.`);
    } else setError(result.error);
  };

  return (
    <Card title="Reset two-step verification">
      {done === 'RESET' ? (
        <Notice tone="success">
          Two-step verification was reset and the account was signed out everywhere. The person sets it up again at the next sign-in, in {setupUrl
            ? <>the administration console: <a href={setupUrl} target="_blank" rel="noopener noreferrer">{setupUrl}</a> (opens a new tab).</>
            : 'the administration console; they ask their administrator for the address.'}
        </Notice>
      ) : null}
      {done === 'PENDING_SECOND_APPROVAL' ? <Notice tone="warning">Nothing has changed yet. A different Super Admin must approve this reset within 72 hours. <Link href="/role-requests">Open Approvals</Link></Notice> : null}
      {warning ? <Notice tone="warning">{warning}</Notice> : null}
      {unknown ? <Notice tone="warning">We do not know if the reset went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
      {error && !fieldError(error, 'reason') ? <Notice tone={error instanceof StepUpCancelled ? 'info' : 'error'}>{userMessage(error)}</Notice> : null}
      {done !== 'RESET' ? (
        <form className="stack" onSubmit={(e) => void submit(e)}>
          <p className="muted">For a staff member who lost their authenticator app and recovery codes. Check who is asking first. You will be asked for an authenticator code.</p>
          <TextField label="Reason for the reset" hint="Recorded in the audit log, for example a ticket number." value={reason} readOnly={unknown || write.busy} onChange={(e) => setReason(e.target.value)} error={fieldError(error, 'reason')} required minLength={5} maxLength={1000} />
          <Button type="submit" variant="danger" loading={write.busy}>{unknown ? 'Try again' : 'Reset two-step verification'}</Button>
        </form>
      ) : null}
    </Card>
  );
}
