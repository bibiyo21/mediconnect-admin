'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { SessionUnavailable } from '@/components/SessionUnavailable';
import { Button, Notice, StateMessage, TextField } from '@/components/ui';
import { api, fieldError, prepareWrites, unwrap, userMessage } from '@/lib/api';
import { useLeave } from '@/components/useLeave';
import { useSession } from '@/lib/session';

/**
 * Privileged accounts must enrol an authenticator before using the console.
 * Shows the setup key (and otpauth link), confirms with a code, then shows
 * the recovery codes once.
 */
export default function MfaSetup() {
  const router = useRouter();
  const { status, account, refresh, codesLost } = useSession();
  const { leave, leaving, leaveError } = useLeave();
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | undefined>();
  const [starting, setStarting] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Whose codes these are, as the server said right after it gave them. Null: it could not say.
  const [owner, setOwner] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const unsaved = useRef(false);

  // Somebody else is here now (or may be): the codes and the key go. Adjusted while rendering, so they are never painted.
  const notTheirs = recoveryCodes !== null && !asking && (owner === null ? status === 'signedIn' : status === 'mfaSetupRequired' || (status === 'signedIn' && account?.id !== owner));
  if (notTheirs) {
    setRecoveryCodes(null);
    setSetup(null);
    setCode('');
  }

  useEffect(() => {
    if (recoveryCodes || !unsaved.current) return;
    unsaved.current = false;
    codesLost();
  }, [recoveryCodes, codesLost]);
  // The page itself can go too: built again for another account, or left for the sign-in page.
  useEffect(() => () => {
    if (unsaved.current) codesLost();
  }, [codesLost]);

  useEffect(() => {
    if (status === 'signedOut') router.replace('/sign-in');
    if (status === 'signedIn' && !recoveryCodes) router.replace('/');
  }, [status, router, recoveryCodes]);

  // The key is shown only after the current password (a session left open must not be enough).
  const start = async (event: FormEvent) => {
    event.preventDefault();
    setStarting(true);
    setError(null);
    setPasswordError(undefined);
    try {
      await prepareWrites();
      setSetup(unwrap(await api.POST('/auth/mfa/totp/setup', { body: { current_password: password } })) as { secret: string; otpauth_uri: string });
      setPassword('');
    } catch (e) {
      const wrong = fieldError(e, 'current_password');
      if (wrong) setPasswordError(wrong);
      else setError(userMessage(e));
    } finally {
      setStarting(false);
    }
  };

  const confirm = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await prepareWrites();
      const data = unwrap(await api.POST('/auth/mfa/totp/confirm', { body: { code: code.trim() } })) as { recovery_codes: string[] };
      unsaved.current = true;
      setAsking(true);
      setRecoveryCodes(data.recovery_codes);
      // Learn whose session this is now, so a later change of person can be seen (review-6w10 m-2).
      setOwner(await refresh());
      setAsking(false);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (recoveryCodes) {
    return (
      <main id="content" className="auth">
        <div className="auth__card stack">
          <h1>Save your recovery codes</h1>
          <p>Each code signs you in once if you lose your phone. Store them somewhere safe; they will not be shown again.</p>
          <p className="muted">If you leave this page before saving them, make a new set under &quot;Recovery codes&quot; in the console, or ask a Super Admin to reset two-step verification.</p>
          <ul className="codes" aria-label="Recovery codes">
            {recoveryCodes.map((c) => <li key={c}><code>{c}</code></li>)}
          </ul>
          <Button onClick={async () => { unsaved.current = false; await refresh(); router.replace('/'); }}>I have saved them, continue</Button>
        </div>
      </main>
    );
  }

  return (
    <main id="content" className="auth">
      <form className="auth__card stack" method="post" onSubmit={(e) => void (setup ? confirm(e) : start(e))}>
        <h1>Set up two-step verification</h1>
        <p className="muted">Console accounts need an authenticator app (for example Google Authenticator or Microsoft Authenticator).</p>
        {status === 'unavailable' ? <SessionUnavailable /> : null}
        {error ? <Notice tone="error">{error}</Notice> : null}
        {!setup && status === 'loading' ? <StateMessage state="loading" message="Checking your sign-in" /> : null}
        {!setup && status === 'mfaSetupRequired' ? (
          <>
            <p>Enter your current password to see your setup key.</p>
            <TextField label="Current password" type="password" autoComplete="current-password" maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} error={passwordError} required />
            <Button type="submit" loading={starting}>Show setup key</Button>
          </>
        ) : null}
        {setup ? (
          <>
            <ol className="steps">
              <li>In your authenticator app, add an account using a setup key.</li>
              <li>
                Enter this key: <code className="secret" aria-label="Setup key">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
              </li>
              <li>Type the 6-digit code the app shows.</li>
            </ol>
            <p className="muted small">On a phone, you can also <a href={setup.otpauth_uri}>open the setup link</a> in your authenticator app.</p>
            <TextField label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} required />
            <Button type="submit" loading={busy}>Confirm</Button>
          </>
        ) : null}
        {leaveError}
        <Button type="button" variant="ghost" loading={leaving} onClick={() => void leave()}>Sign out</Button>
      </form>
    </main>
  );
}
