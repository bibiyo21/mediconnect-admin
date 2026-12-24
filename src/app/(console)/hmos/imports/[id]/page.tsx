'use client';

import { useParams } from 'next/navigation';
import { useState } from 'react';
import { HMO_TABS, Tabs, useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, Results } from '@/components/ui';
import { api, formatDateTime, unwrap } from '@/lib/api';
import { DECISION, DIFF, hmoMessage, IMPORT_STATUS, REGULATORY, rowErrors, VERIFICATION, type ImportBatch, type ImportRecord } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
type Diff = 'NEW' | 'CHANGED' | 'UNCHANGED' | 'REMOVED';

export default function ImportReview() {
  const { id } = useParams<{ id: string }>();
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [diff, setDiff] = useState('');
  const [decision, setDecision] = useState('');
  const [page, setPage] = useState(1);
  const batch = useLoad(async () => unwrap(await api.GET('/admin/hmos/imports/{id}', { params: { path: { id } } })) as ImportBatch, [id]);
  const records = useLoad(async () => {
    const result = await api.GET('/admin/hmos/imports/{id}/records', { params: { path: { id }, query: {
      page, per_page: 25,
      ...(diff ? { diff_type: diff as Diff } : {}),
      ...(decision ? { review_decision: decision as 'PENDING' } : {}),
    } } });
    return { rows: unwrap(result), meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [id, diff, decision, page]);

  const reloadAll = () => { batch.reload(); records.reload(); };
  const refused = (e?: unknown) => {
    if (e) setOutcome({ tone: 'warning', text: `Not changed: ${hmoMessage(e)} The import has been read again.` });
    reloadAll();
  };
  const b = batch.data;
  const data = records.data;
  const stale = records.stale;
  const open = b?.status === 'IN_REVIEW';

  return (
    <>
      <PageHeader title="Review import" description={b ? `${b.source.name}, published ${b.publication_date}` : undefined} />
      <Tabs label="HMO sections" items={HMO_TABS} />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {batch.loading && !b ? <StateMessage state="loading" message="Loading the import" /> : null}
      {batch.error ? <StateMessage state="error" message={hmoMessage(batch.error)} onRetry={batch.reload} /> : null}
      {b && !batch.error ? (
        <>
          <Card title="Summary">
            <div className="badges"><Badge tone={IMPORT_STATUS[b.status]?.tone}>{IMPORT_STATUS[b.status]?.label ?? b.status}</Badge></div>
            <p>{b.counts.new} new · {b.counts.changed} changed · {b.counts.unchanged} unchanged · {b.counts.removed} removed · {b.counts.invalid} with errors</p>
            <p className="muted">Uploaded {formatDateTime(b.retrieved_at)}{b.applied_at ? ` · Applied ${formatDateTime(b.applied_at)}` : ''}</p>
          </Card>
          {open ? <Finish batch={b} onRefused={refused} onCheck={reloadAll} onDone={(text) => { setOutcome({ tone: 'success', text }); reloadAll(); }} /> : null}

          <div className="filters">
            <SelectField label="Change" value={diff} onChange={(e) => { setDiff(e.target.value); setPage(1); }}>
              <option value="">All rows</option>
              {Object.entries(DIFF).map(([v, d]) => <option key={v} value={v}>{d.label}</option>)}
            </SelectField>
            <SelectField label="Decision" value={decision} onChange={(e) => { setDecision(e.target.value); setPage(1); }}>
              <option value="">Any</option>
              {Object.entries(DECISION).map(([v, d]) => <option key={v} value={v}>{d.label}</option>)}
            </SelectField>
          </div>
          {records.loading && !data ? <StateMessage state="loading" message="Loading rows" /> : null}
          {records.error ? <StateMessage state="error" message={hmoMessage(records.error)} onRetry={records.reload} /> : null}
          <Results stale={stale}>
            {!records.error && data && data.rows.length === 0 ? <StateMessage state="empty" message="No rows match." /> : null}
            {!records.error ? data?.rows.map((r) => <Row key={`${r.id}:${r.review_decision}`} batchId={id} record={r} open={open} onRefused={refused} onCheck={reloadAll} />) : null}
          </Results>
          {!records.error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
        </>
      ) : null}
    </>
  );
}

function Row({ batchId, record, open, onRefused, onCheck }: { batchId: string; record: ImportRecord; open: boolean; onRefused: (e: unknown) => void; onCheck: () => void }) {
  const write = useHmoWrite();
  // The answer to a decision is the row itself, so the list is not read again for each one.
  // It is kept only until the rows are read again, so a newer version of the organization is never hidden.
  const [saved, setSaved] = useState<{ from: ImportRecord; row: ImportRecord } | null>(null);
  const r = saved?.from === record ? saved.row : record;
  const title = `${r.row_number === null ? 'Not in this file' : `Row ${r.row_number}`}: ${r.proposed.name}`;
  const { messages, blocked } = rowErrors(r);

  const decide = (decision: 'APPROVE' | 'REJECT' | 'DEFER') =>
    // An approval names the version of the organization on screen, so the server refuses one that changed since.
    void write.send(`decide:${r.id}`, { decision, ...(decision === 'APPROVE' && r.current ? { organization_version: r.current.version } : {}) }, async (key, body) =>
      unwrap(await api.POST('/admin/hmos/imports/{id}/records/{recordId}/decision', { params: { path: { id: batchId, recordId: r.id }, header: { 'Idempotency-Key': key } }, body })),
    { onDone: (row) => setSaved({ from: record, row }), onRefused });

  return (
    <Card title={title}>
      <div className="badges">
        <Badge tone={DIFF[r.diff_type]?.tone}>{DIFF[r.diff_type]?.label ?? r.diff_type}</Badge>
        {r.diff_type === 'UNCHANGED' ? null : <Badge tone={DECISION[r.review_decision]?.tone}>{DECISION[r.review_decision]?.label ?? r.review_decision}</Badge>}
      </div>
      {r.diff_type === 'REMOVED' ? (
        <p>Approving marks this organization as “Not listed by the regulator”. Nothing is deactivated or deleted.</p>
      ) : (
        <div className="filters">
          {r.current ? <Values heading="In the directory now" name={r.current.name} legal={r.current.legal_name} license={r.current.license_number} /> : null}
          <Values heading="In the file" name={r.proposed.name} legal={r.proposed.legal_name} license={r.proposed.license_number} />
        </div>
      )}
      {r.current ? (
        <p className="muted">
          {REGULATORY[r.current.regulatory_status as keyof typeof REGULATORY] ?? r.current.regulatory_status} · {VERIFICATION[r.current.verification_status]?.label ?? r.current.verification_status}
        </p>
      ) : null}
      {r.diff_type === 'CHANGED' ? <p className="muted">The display name does not change, and a blank licence number never erases one. Approving marks it verified and listed.</p> : null}
      {messages.map((m) => <Notice key={m} tone={blocked ? 'error' : 'info'}>{m}</Notice>)}
      {!open || r.diff_type === 'UNCHANGED' ? null : (
        <>
          {write.pending ? <Notice tone="warning">We do not know if this went through. Trying again sends the same decision, so it cannot be done twice.</Notice> : null}
          {write.error ? <Notice tone="error">{hmoMessage(write.error)}</Notice> : null}
          <div className="row-actions" role="group" aria-label={`Decision for ${title}`}>
            {write.pending ? (
              <>
                <Button loading={write.busy} onClick={() => decide('DEFER') /* the held request is sent again, whatever is passed */}>Try again</Button>
                <Button variant="secondary" disabled={write.busy} onClick={() => { write.reset(); onCheck(); }}>Close and check</Button>
              </>
            ) : (
              <>
                <Button disabled={write.busy || blocked} aria-pressed={r.review_decision === 'APPROVE'} onClick={() => decide('APPROVE')}>Approve</Button>
                <Button variant="secondary" disabled={write.busy} aria-pressed={r.review_decision === 'REJECT'} onClick={() => decide('REJECT')}>Reject</Button>
                <Button variant="secondary" disabled={write.busy} aria-pressed={r.review_decision === 'DEFER'} onClick={() => decide('DEFER')}>Defer</Button>
              </>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function Values({ heading, name, legal, license }: { heading: string; name: string; legal: string; license: string | null }) {
  return (
    <div>
      <h3>{heading}</h3>
      <p>Name: {name}</p>
      <p>Legal name: {legal}</p>
      <p>Licence number: {license ?? 'none'}</p>
    </div>
  );
}

/** Apply (step-up) or abandon the whole import. */
function Finish({ batch, onRefused, onCheck, onDone }: { batch: ImportBatch; onRefused: (e: unknown) => void; onCheck: () => void; onDone: (text: string) => void }) {
  const [action, setAction] = useState<'apply' | 'abandon' | null>(null);
  const write = useHmoWrite();
  const close = (unknown: boolean) => { setAction(null); if (unknown) onCheck(); };
  const path = { id: batch.id };

  if (!action) {
    return (
      <div className="row-actions">
        <Button onClick={() => { write.reset(); setAction('apply'); }}>Apply import</Button>
        <Button variant="danger" onClick={() => { write.reset(); setAction('abandon'); }}>Abandon import</Button>
      </div>
    );
  }
  return action === 'apply' ? (
    <Card title="Apply import">
      <WriteForm write={write} label="Apply import" submitLabel="Apply approved rows" onCancel={close}
        onSubmit={() => void write.send('import-apply', {}, async (key) =>
          unwrap(await api.POST('/admin/hmos/imports/{id}/apply', { params: { path, header: { 'Idempotency-Key': key } } })),
        { onDone: () => onDone('The import was applied.'), onRefused })}>
        <p>Every approved row is written to the directory, all or nothing. Rejected rows are left out. A deferred row has to be approved or rejected first. This cannot be undone here.</p>
        <Tally batch={batch} />
      </WriteForm>
    </Card>
  ) : (
    <Card title="Abandon import">
      <WriteForm write={write} label="Abandon import" submitLabel="Abandon this import" danger onCancel={close}
        onSubmit={() => void write.send('import-abandon', {}, async (key) =>
          unwrap(await api.POST('/admin/hmos/imports/{id}/abandon', { params: { path, header: { 'Idempotency-Key': key } } })),
        { onDone: () => onDone('The import was abandoned. The directory did not change.'), onRefused })}>
        <p>The staged rows and your decisions are dropped. The directory does not change.</p>
      </WriteForm>
    </Card>
  );
}

/** Read when the confirmation opens. Unchanged rows cannot be decided, so they always count as pending and are taken out. */
function Tally({ batch }: { batch: ImportBatch }) {
  const { data, error } = useLoad(async () => {
    const count = async (review_decision: 'APPROVE' | 'PENDING' | 'DEFER') => {
      const result = await api.GET('/admin/hmos/imports/{id}/records', { params: { path: { id: batch.id }, query: { review_decision, per_page: 1 } } });
      unwrap(result);
      return (result.data as unknown as { meta: Meta }).meta.total;
    };
    const [approved, pending, deferred] = await Promise.all([count('APPROVE'), count('PENDING'), count('DEFER')]);
    return { approved, undecided: pending - batch.counts.unchanged + deferred };
  }, [batch.id]);

  if (error) return <Notice tone="warning">The decisions could not be counted. The server still refuses to apply while a row is undecided.</Notice>;
  if (!data) return <p role="status">Counting decisions…</p>;
  return (
    <>
      <p><strong>{data.approved}</strong> {data.approved === 1 ? 'row is' : 'rows are'} approved.</p>
      {data.undecided > 0 ? <Notice tone="warning">{data.undecided} new, changed or removed {data.undecided === 1 ? 'row is' : 'rows are'} still undecided or deferred. Approve or reject every one before applying.</Notice> : null}
    </>
  );
}
