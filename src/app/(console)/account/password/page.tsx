'use client';

/**
 * Change your own password (POST /auth/change-password). The server asks for the current password again, keeps
 * this device signed in and signs out the others. After a lost answer the current password may already be the
 * new one, so the form is emptied and nothing is sent again by itself.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Card, Notice, PageHeader, TextField } from '@/components/ui';
import { api, ApiError, fieldError, prepareWrites, SignInChanged, unwrap, userMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

const PASSWORD_UNKNOWN = 'We could not confirm whether your password was changed. It may have been. If you try again and your current password is refused, use the new one instead.';
const TIMEOUT_MS = 10_000;

export default function ChangePassword() {
  const { refresh } = useSession();
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [mismatch, setMismatch] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [unknown, setUnknown] = useState(false);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  const form = useRef<HTMLFormElement>(null);
  const result = useRef<HTMLDivElement>(null);
  // After an answer, the keyboard goes to the wrong field, or to what happened (review-6w10 n-5).
  useEffect(() => {
    if (busy) return;
    const wrong = form.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (wrong) wrong.focus();
    else if (done || unknown || error) result.current?.focus();
  }, [busy, done, unknown, error, mismatch]);

  const clear = () => {
    setCurrent('');
    setPassword('');
    setConfirmation('');
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setUnknown(false);
    setDone(false);
    setMismatch(password !== confirmation);
    if (password !== confirmation) return;
    setBusy(true);
    let sent = false;
    try {
      await prepareWrites();
      sent = true;
      unwrap(await api.POST('/auth/change-password', { body: { current_password: current, password, password_confirmation: confirmation }, signal: AbortSignal.timeout(TIMEOUT_MS) }));
      clear();
      setDone(true);
    } catch (e) {
      if (e instanceof SignInChanged) return;
      if (e instanceof ApiError && e.status === 401) void refresh();
      // 0: stopped before it left, because the session could not be confirmed.
      if (sent && (!(e instanceof ApiError) || e.status >= 500)) {
        clear();
        setUnknown(true);
      } else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const shown = ['current_password', 'password'].some((field) => fieldError(error, field));
  return (
    <>
      <PageHeader title="Change password" description="You stay signed in here. Your other devices are signed out." />
      <div ref={result} tabIndex={-1}>
      {done ? <Notice tone="success">Your password was changed. Your other devices were signed out.</Notice> : null}
      {unknown ? <Notice tone="warning">{PASSWORD_UNKNOWN}</Notice> : null}
      {error && !shown ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      </div>
      <Card>
        <form ref={form} className="stack" method="post" onSubmit={(e) => void submit(e)}>
          <TextField label="Current password" type="password" autoComplete="current-password" maxLength={128} value={current} onChange={(e) => setCurrent(e.target.value)} error={fieldError(error, 'current_password')} required />
          <TextField label="New password" type="password" autoComplete="new-password" hint="At least 10 characters, with letters and numbers." minLength={10} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError(error, 'password')} required />
          <TextField label="Confirm new password" type="password" autoComplete="new-password" maxLength={128} value={confirmation} onChange={(e) => setConfirmation(e.target.value)} error={mismatch ? 'The passwords do not match.' : undefined} required />
          <Button type="submit" loading={busy}>Change password</Button>
        </form>
      </Card>
    </>
  );
}
