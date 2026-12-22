'use client';

import { useState } from 'react';
import { useHmoWrite, WriteForm } from '@/components/hmo';
import { Button, TextField } from '@/components/ui';
import { fieldError } from '@/lib/api';
import { orNull } from '@/lib/hmos';

export type Verdict = 'verify' | 'reject';

/** Verify (note optional) or reject (note required). Rejecting a verified record withdraws it. */
export function ReviewActions({ id, subject, canVerify, canReject, send, onDone, reload }: {
  id: string;
  /** What is being reviewed, for the button names. */
  subject: string;
  canVerify: boolean;
  canReject: boolean;
  send: (verdict: Verdict, note: string | null, key: string) => Promise<unknown>;
  onDone: (verdict: Verdict) => void;
  reload: (error?: unknown) => void;
}) {
  const write = useHmoWrite();
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);

  if (!verdict) {
    if (!canVerify && !canReject) return null;
    return (
      <div className="row-actions">
        {canVerify ? <Button onClick={() => setVerdict('verify')} aria-label={`Verify ${subject}`}>Verify</Button> : null}
        {canReject ? <Button variant="danger" onClick={() => setVerdict('reject')} aria-label={`Reject ${subject}`}>Reject</Button> : null}
      </div>
    );
  }
  const submit = () => {
    if (verdict === 'reject' && note.trim().length < 3) return setMissing(true);
    setMissing(false);
    void write.send(`${verdict}:${id}`, orNull(note), (key, body) => send(verdict, body, key), { onDone: () => { setVerdict(null); setNote(''); onDone(verdict); }, onRefused: reload });
  };
  return (
    <WriteForm write={write} label={`${verdict === 'verify' ? 'Verify' : 'Reject'} ${subject}`} submitLabel={verdict === 'verify' ? 'Confirm verification' : 'Confirm rejection'}
      danger={verdict === 'reject'} onSubmit={submit} onCancel={(unknown) => { setVerdict(null); setNote(''); if (unknown) reload(); }}>
      <TextField label={verdict === 'reject' ? 'Reason for rejecting' : 'Note (optional)'} hint="The submitter may see this. No patient details." value={note} maxLength={500}
        onChange={(e) => setNote(e.target.value)} error={fieldError(write.error, 'note') ?? (missing && note.trim().length < 3 ? 'Give a reason of at least 3 characters.' : undefined)} />
    </WriteForm>
  );
}
