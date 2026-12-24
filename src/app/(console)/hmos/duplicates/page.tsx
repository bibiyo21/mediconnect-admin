'use client';

import Link from 'next/link';
import { useState } from 'react';
import { HMO_TABS, MergeForm, Tabs, useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, unwrap } from '@/lib/api';
import { hmoMessage, orNull, VERIFICATION, type Duplicate, type Ref } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
const RELATIONSHIPS = { SAME_ORGANIZATION: 'Same organization', RELATED_BRAND: 'Related brand', POSSIBLE_ALIAS: 'Possible other name', NOT_DUPLICATE: 'Not a duplicate' };

export default function Duplicates() {
  const [status, setStatus] = useState('OPEN');
  const [page, setPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/hmos/duplicates', { params: { query: { page, per_page: 25, status: status as 'OPEN' } } });
    return { rows: unwrap(result) as Duplicate[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [status, page]);
  const refused = (e?: unknown) => {
    if (e) setOutcome({ tone: 'warning', text: `Not changed: ${hmoMessage(e)} The list has been read again.` });
    reload();
  };

  return (
    <>
      <PageHeader title="Possible duplicates" description="Recording a decision never merges anything. Merging is a separate step." />
      <Tabs label="HMO sections" items={HMO_TABS} />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      <div className="filters">
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); setOutcome(null); }}>
          <option value="OPEN">Open</option><option value="RESOLVED">Resolved</option><option value="DISMISSED">Dismissed</option>
        </SelectField>
      </div>
      {loading && !data ? <StateMessage state="loading" message="Loading pairs" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && data.rows.length === 0 ? <StateMessage state="empty" message="No pairs here." /> : null}
        {!error ? data?.rows.map((d) => <PairCard key={d.id} pair={d} reload={refused} onDone={(text) => { setOutcome({ tone: 'success', text }); reload(); }} />) : null}
      </Results>
      {!error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
    </>
  );
}

function PairCard({ pair: d, reload, onDone }: { pair: Duplicate; reload: (error?: unknown) => void; onDone: (m: string) => void }) {
  const write = useHmoWrite();
  const [relationship, setRelationship] = useState('SAME_ORGANIZATION');
  const [note, setNote] = useState('');
  const [merge, setMerge] = useState<{ from: Ref; into: Ref } | null>(null);
  const merged = d.source.merged || d.candidate.merged;
  const canMerge = !merged && (d.review_status === 'OPEN' || d.relationship_type === 'SAME_ORGANIZATION');

  return (
    <Card title={`${d.source.name} and ${d.candidate.name}`}>
      <ul className="settings-list">
        {[d.source, d.candidate].map((h) => (
          <li key={h.id}>
            <Link href={`/hmos/${h.id}`}>{h.name}</Link>
            <Badge tone={VERIFICATION[h.verification_status]?.tone}>{VERIFICATION[h.verification_status]?.label ?? h.verification_status}</Badge>
            {h.merged ? <Badge>Merged</Badge> : null}
          </li>
        ))}
      </ul>
      <p className="muted">Name similarity {Math.round(d.similarity_score * 100)}%</p>
      {d.review_status === 'OPEN' ? (
        <WriteForm write={write} label={`Decision for ${d.source.name} and ${d.candidate.name}`} submitLabel="Record decision"
          onSubmit={() => void write.send(`classify:${d.id}`, { relationship_type: relationship as 'NOT_DUPLICATE', note: orNull(note) }, async (key, body) =>
            unwrap(await api.POST('/admin/hmos/duplicates/{id}/classify', { params: { path: { id: d.id }, header: { 'Idempotency-Key': key } }, body })),
          { onDone: () => onDone('The decision was recorded.'), onRefused: reload })}>
          <div className="filters">
            <SelectField label="Relationship" value={relationship} onChange={(e) => setRelationship(e.target.value)}>
              {Object.entries(RELATIONSHIPS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </SelectField>
            <TextField label="Note (optional)" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </div>
        </WriteForm>
      ) : <p>Decision: {RELATIONSHIPS[d.relationship_type as keyof typeof RELATIONSHIPS] ?? d.relationship_type}</p>}
      {merged ? <p className="muted">Already merged. There is nothing left to merge.</p> : null}
      {!canMerge ? null : merge ? (
        <MergeForm source={merge.from} destination={merge.into} onMerged={(summary) => { setMerge(null); onDone(summary); }} onCancel={(unknown) => { setMerge(null); if (unknown) reload(); }} />
      ) : (
        <div className="row-actions">
          <Button variant="danger" onClick={() => setMerge({ from: d.source, into: d.candidate })}>Merge {d.source.name} into {d.candidate.name}</Button>
          <Button variant="danger" onClick={() => setMerge({ from: d.candidate, into: d.source })}>Merge {d.candidate.name} into {d.source.name}</Button>
        </div>
      )}
    </Card>
  );
}
