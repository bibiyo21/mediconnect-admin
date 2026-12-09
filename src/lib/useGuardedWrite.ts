'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStepUp } from '@/components/StepUp';
import { newIdempotencyKey, prepareWrites, StepUpCancelled } from '@/lib/api';
import { outcomeUnknown } from '@/lib/refunds';

/** A write that was sent and got no usable answer. A retry must repeat it exactly, with the same key. */
export interface Attempt {
  kind: string;
  key: string;
  body: unknown;
}

export type WriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown; retried: boolean; skipped?: boolean };

/**
 * One critical write at a time, with step-up. The Idempotency-Key is made once per action and reused on every retry
 * when the outcome is unknown (no answer, 5xx, "in progress"). After a refusal the key is dropped, so the next
 * try is a new request. While an attempt is unknown, only the same kind with the same body can be sent.
 * The body is held in memory only, never in the URL, storage or console.
 */
export function useGuardedWrite() {
  const runWithStepUp = useStepUp();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Attempt | null>(null);
  const pendingRef = useRef<Attempt | null>(null);
  const busyRef = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; pendingRef.current = null; };
  }, []);

  const hold = useCallback((attempt: Attempt | null) => {
    pendingRef.current = attempt;
    if (alive.current) setPending(attempt);
  }, []);

  const run = useCallback(async <B, T>(kind: string, body: B, send: (key: string, body: B) => Promise<T>): Promise<WriteResult<T>> => {
    if (busyRef.current) return { ok: false, error: null, retried: false, skipped: true };
    const earlier = pendingRef.current?.kind === kind ? pendingRef.current : null;
    const attempt: Attempt = earlier ?? { kind, key: newIdempotencyKey(), body };
    let sent = false;
    busyRef.current = true;
    setBusy(true);
    try {
      const value = await runWithStepUp(async () => {
        sent = false;
        await prepareWrites();
        sent = true;
        return send(attempt.key, attempt.body as B);
      });
      hold(null);
      return { ok: true, value };
    } catch (error) {
      if (error instanceof StepUpCancelled) return { ok: false, error, retried: Boolean(earlier) }; // nothing was sent: keep any earlier attempt
      hold(sent && outcomeUnknown(error) ? attempt : null);
      return { ok: false, error, retried: Boolean(earlier) };
    } finally {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    }
  }, [runWithStepUp, hold]);

  return { run, busy, pending, discard: useCallback(() => hold(null), [hold]) };
}
