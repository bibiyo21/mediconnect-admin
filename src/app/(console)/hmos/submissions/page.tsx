'use client';

import { useState } from 'react';
import { EMPTY_ORGANIZATION, HMO_TABS, HmoPicker, organizationBody, OrganizationInputs, Tabs, useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, fieldError, formatDateTime, unwrap } from '@/lib/api';
import { hmoMessage, orNull, SUBMISSION_STATUS, type Candidate, type Submission } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
type Action = 'resolve' | 'approve' | 'reject' | 'request-info';

export default function Submissions() {
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/hmos/submissions', { params: { query: { page, per_page: 25, ...(status ? { status: status as 'REJECTED' } : {}) } } });
    return { rows: unwrap(result) as Submission[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [status, page]);
  const refused = (e?: unknown) => {
    if (e) setOutcome({ tone: 'warning', text: `Not changed: ${hmoMessage(e)} The list has been read again.` });
    reload();
  };

  return (
    <>
      <PageHeader title="HMO submissions" description="Names patients typed that matched no organization. Nothing is matched automatically." />
      <Tabs label="HMO sections" items={HMO_TABS} />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      <div className="filters">
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setOutcome(null); }}>
          <option value="">Open</option>
          {Object.entries(SUBMISSION_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </SelectField>
      </div>
      {loading && !data ? <StateMessage state="loading" message="Loading submissions" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && data.rows.length === 0 ? <StateMessage state="empty" message="No submissions here." /> : null}
        {!error ? data?.rows.map((s) => <SubmissionCard key={s.id} submission={s} reload={refused} onDone={(text) => { setOutcome({ tone: 'success', text }); reload(); }} />) : null}
      </Results>
      {!error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
    </>
  );
}

const ACTIONS: Record<Action, string> = { resolve: 'Match to an organization', approve: 'Add as new organization', 'request-info': 'Ask for more information', reject: 'Reject' };

function SubmissionCard({ submission: s, reload, onDone }: { submission: Submission; reload: (error?: unknown) => void; onDone: (m: string) => void }) {
  const [action, setAction] = useState<Action | null>(null);
  const open = s.status === 'PENDING_REVIEW' || s.status === 'NEEDS_INFO';
  const candidates = (Array.isArray(s.candidates) ? s.candidates : []) as unknown as Candidate[];
  return (
    <Card title={s.submitted_name}>
      <div className="badges"><Badge tone={open ? 'warning' : 'neutral'}>{SUBMISSION_STATUS[s.status] ?? s.status}</Badge></div>
      <p className="muted">Sent by {s.submitter_count} {s.submitter_count === 1 ? 'person' : 'people'} · first on {formatDateTime(s.created_at)}</p>
      {s.resolved_hmo?.id ? <p>Matched to {s.resolved_hmo.name}.</p> : null}
      {candidates.length > 0 ? <p>Similar organizations (suggestions only): {candidates.map((c) => c.name).join(', ')}</p> : null}
      {!open ? null : action ? (
        <Decision submission={s} action={action} candidates={candidates} onDone={(m) => { setAction(null); onDone(m); }} reload={reload} onCancel={(unknown) => { setAction(null); if (unknown) reload(); }} />
      ) : (
        <div className="row-actions">
          {(Object.keys(ACTIONS) as Action[]).map((a) => (
            <Button key={a} variant={a === 'reject' ? 'danger' : 'secondary'} onClick={() => setAction(a)} aria-label={`${ACTIONS[a]}: ${s.submitted_name}`}>{ACTIONS[a]}</Button>
          ))}
        </div>
      )}
    </Card>
  );
}

function Decision({ submission: s, action, candidates, onDone, reload, onCancel }: {
  submission: Submission; action: Action; candidates: Candidate[]; onDone: (m: string) => void; reload: (error?: unknown) => void; onCancel: (unknown: boolean) => void;
}) {
  const write = useHmoWrite();
  const [hmoId, setHmoId] = useState('');
  const [note, setNote] = useState('');
  const [form, setForm] = useState({ ...EMPTY_ORGANIZATION, canonical_name: s.submitted_name });
  const [missing, setMissing] = useState(false);
  const needsNote = action === 'reject' || action === 'request-info';

  const submit = () => {
    if ((action === 'resolve' && !hmoId) || (needsNote && note.trim().length < 3)) return setMissing(true);
    setMissing(false);
    const request = (key: string) => ({ params: { path: { id: s.id }, header: { 'Idempotency-Key': key } } });
    const opts = { onRefused: reload };
    if (action === 'resolve') {
      void write.send(`resolve:${s.id}`, { hmo_id: hmoId, note: orNull(note) }, async (key, body) => unwrap(await api.POST('/admin/hmos/submissions/{id}/resolve', { ...request(key), body })),
        { ...opts, onDone: () => onDone(`Matched “${s.submitted_name}”.`) });
    } else if (action === 'approve') {
      const body = { ...organizationBody(form), source_reference: form.source_reference.trim(), note: orNull(note) };
      void write.send(`approve:${s.id}`, body, async (key, b) => unwrap(await api.POST('/admin/hmos/submissions/{id}/approve', { ...request(key), body: b })),
        { ...opts, onDone: () => onDone(`Added ${body.canonical_name}.`) });
    } else {
      const path = action === 'reject' ? '/admin/hmos/submissions/{id}/reject' as const : '/admin/hmos/submissions/{id}/request-info' as const;
      void write.send(`${action}:${s.id}`, { note: note.trim() }, async (key, body) => unwrap(await api.POST(path, { ...request(key), body })),
        { ...opts, onDone: () => onDone(action === 'reject' ? `Rejected “${s.submitted_name}”.` : `Marked “${s.submitted_name}” as needing information.`) });
    }
  };

  return (
    <WriteForm write={write} label={`${ACTIONS[action]}: ${s.submitted_name}`} submitLabel={ACTIONS[action]} danger={action === 'reject'} onSubmit={submit} onCancel={onCancel}>
      {action === 'resolve' ? (
        <HmoPicker label="Organization" value={hmoId} onChange={setHmoId} suggestions={candidates.map((c) => ({ id: c.hmo_id, name: c.name }))}
          error={fieldError(write.error, 'hmo_id') ?? (missing && !hmoId ? 'Choose an organization.' : undefined)} />
      ) : null}
      {action === 'approve' ? <OrganizationInputs value={form} onChange={setForm} error={write.error} /> : null}
      <TextField label={needsNote ? 'Note' : 'Note (optional)'} hint="Internal. No patient details." value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)}
        error={fieldError(write.error, 'note') ?? (missing && needsNote && note.trim().length < 3 ? 'Write a note of at least 3 characters.' : undefined)} />
    </WriteForm>
  );
}
