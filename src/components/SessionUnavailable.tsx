'use client';

import { useSession } from '@/lib/session';
import { Button, Notice } from './ui';

/** The session check got no answer: say so and offer to check again. Never treated as signed out. */
export function SessionUnavailable() {
  const { checking, refresh } = useSession();
  return (
    <Notice tone="warning">
      <div className="stack">
        <span>We could not check your sign-in. You may still be signed in.</span>
        <Button type="button" variant="secondary" loading={checking} onClick={() => void refresh()}>Try again</Button>
      </div>
    </Notice>
  );
}
