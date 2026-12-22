'use client';

import { useState } from 'react';
import { ApiError, userMessage } from '@/lib/api';
import { useSession } from '@/lib/session';
import { Button, Notice } from './ui';

/** The sign-out action every "Sign out" button uses: busy state, and a message with a retry when it fails. */
export function useLeave() {
  const { signOut } = useSession();
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const leave = async () => {
    setLeaving(true);
    setError(null);
    try {
      await signOut();
    } catch (e) {
      // Without an answer (network, time limit) the logout may or may not have reached the server.
      setError(`${e instanceof ApiError ? 'You are still signed in.' : 'We could not confirm that you are signed out.'} ${userMessage(e)}`);
    } finally {
      setLeaving(false);
    }
  };

  const leaveError = error ? (
    <Notice tone="error">
      <div className="stack">
        <span>{error}</span>
        {/* The pressed button lost focus while it was disabled, so put focus on the way forward. */}
        <Button type="button" variant="secondary" autoFocus onClick={() => void leave()}>Try signing out again</Button>
      </div>
    </Notice>
  ) : null;

  return { leave, leaving, leaveError };
}
