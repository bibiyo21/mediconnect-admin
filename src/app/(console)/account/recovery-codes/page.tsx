'use client';

/**
 * New recovery codes (POST /auth/mfa/recovery-codes): the current password and a fresh step-up. The old codes stop working and the
 * new ones are in this answer only. After a lost answer the old ones may already be dead, so the page says to make another set.
 * The codes live in component state: another account rebuilds the console, so they never outlive their owner.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useStepUp } from '@/components/StepUp';
import { Button, Card, Notice, PageHeader, TextField } from '@/components/ui';
import { api, ApiError, fieldError, prepareWrites, SignInChanged, unwrap, userMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

export const CODES_UNKNOWN = 'We could not confirm whether new codes were made. Your old codes may no longer work. Make new codes again and save them.';
const TIMEOUT_MS = 10_000;

export default function RecoveryCodes() {
  const { refresh, codesLost } = useSession();
  const runWithStepUp = useStepUp();
  const [password, setPassword] = useState('');
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [unknown, setUnknown] = useState(false);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const unsaved = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const form = useRef<HTMLFormElement>(null);

  // Leaving the page, or another person taking over, with codes nobody confirmed: say so where they land.
  useEffect(() => () => {
    if (unsaved.current) codesLost();
  }, [codesLost]);

  useEffect(() => {
    if (codes) heading.current?.focus();
  }, [codes]);
  useEffect(() => {
    if (!busy && error) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [busy, error]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setUnknown(false);
    setSaved(false);
    let sent = false;
    try {
      const data = await runWithStepUp(async () => {
        sent = false;
        await prepareWrites();
        sent = true;
        return unwrap(await api.POST('/auth/mfa/recovery-codes', { body: { current_password: password }, signal: AbortSignal.timeout(TIMEOUT_MS) }));
      });
      setPassword('');
      unsaved.current = true;
      setCodes((data as { recovery_codes: string[] }).recovery_codes);
    } catch (e) {
      if (e instanceof SignInChanged) return;
      if (e instanceof ApiError && e.status === 401 && e.code !== 'STEP_UP_REQUIRED') void refresh();
      if (sent && (!(e instanceof ApiError) || e.status >= 500)) {
        setPassword('');
        setUnknown(true);
      } else setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (codes) {
    return (
      <>
        <PageHeader title="Recovery codes" />
        <Card>
          <h2 ref={heading} tabIndex={-1} className="card__title">Save your new recovery codes</h2>
          <p>Your old codes no longer work. Each new code signs you in once if you lose your authenticator app. They will not be shown again.</p>
          <ul className="codes" aria-label="Recovery codes">
            {codes.map((c) => <li key={c}><code>{c}</code></li>)}
          </ul>
          <Button onClick={() => { unsaved.current = false; setCodes(null); setSaved(true); }}>I have saved them</Button>
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader title="Recovery codes" description="Make a new set if you have used or lost your codes. The old ones stop working." />
      {saved ? <Notice tone="success">Your new recovery codes are in force. They are no longer shown here.</Notice> : null}
      {unknown ? <Notice tone="warning">{CODES_UNKNOWN}</Notice> : null}
      {error && !fieldError(error, 'current_password') ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      <Card>
        <form ref={form} className="stack" method="post" onSubmit={(e) => void submit(e)}>
          <p className="muted">You will also be asked for an authenticator code.</p>
          <TextField label="Current password" type="password" autoComplete="current-password" maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} error={fieldError(error, 'current_password')} required />
          <Button type="submit" loading={busy}>Make new recovery codes</Button>
        </form>
      </Card>
    </>
  );
}
