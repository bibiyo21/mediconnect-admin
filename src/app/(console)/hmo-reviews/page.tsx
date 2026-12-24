'use client';

import Link from 'next/link';
import { useState } from 'react';
import { type Outcome } from '@/components/hmo';
import { ReviewActions } from '@/components/hmo-review';
import { Badge, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, Results } from '@/components/ui';
import { api, unwrap } from '@/lib/api';
import { hmoMessage, NOT_ON_REGISTER, VERIFICATION, type Acceptance, type Accreditation } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
type Kind = 'accreditations' | 'acceptances';
const STATUSES = ['PENDING', 'VERIFIED', 'REJECTED', 'EXPIRED', 'SELF_REPORTED'] as const;

export default function HmoReviews() {
  const [kind, setKind] = useState<Kind>('accreditations');
  const [status, setStatus] = useState<(typeof STATUSES)[number]>('PENDING');
  const [page, setPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET(kind === 'accreditations' ? '/admin/hmo-reviews/accreditations' : '/admin/hmo-reviews/acceptances', { params: { query: { status, page, per_page: 25 } } });
    return { kind, rows: unwrap(result) as unknown[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [kind, status, page]);
  const current = data?.kind === kind ? data : null;
  const refused = (e?: unknown) => {
    if (e) setOutcome({ tone: 'warning', text: `Not changed: ${hmoMessage(e)} The list has been read again.` });
    reload();
  };
  const done = (text: string) => { setOutcome({ tone: 'success', text }); reload(); };

  return (
    <>
      <PageHeader title="HMO reviews" description="Nothing is shown to patients as accredited or accepted until it is verified here." />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      <div className="filters">
        <SelectField label="Review" value={kind} onChange={(e) => { setKind(e.target.value as Kind); setPage(1); setOutcome(null); }}>
          <option value="accreditations">Clinic accreditations</option><option value="acceptances">Doctor HMO acceptances</option>
        </SelectField>
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); setOutcome(null); }}>
          {STATUSES.map((s) => <option key={s} value={s}>{VERIFICATION[s].label}</option>)}
        </SelectField>
      </div>
      {loading && !current ? <StateMessage state="loading" message="Loading reviews" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale && current !== null}>
        {!error && current && current.rows.length === 0 ? <StateMessage state="empty" message="Nothing to review here." /> : null}
        {!error && current?.kind === 'accreditations' ? (current.rows as Accreditation[]).map((a) => <AccreditationRow key={a.id} item={a} />) : null}
        {!error && current?.kind === 'acceptances' ? (current.rows as Acceptance[]).map((a) => <AcceptanceRow key={a.id} item={a} onDone={done} reload={refused} />) : null}
      </Results>
      {!error && current?.meta && (current.rows.length > 0 || page > 1) ? <Pagination page={current.meta.page} lastPage={current.meta.last_page} total={current.meta.total} onPage={setPage} busy={stale} /> : null}
    </>
  );
}

function AccreditationRow({ item: a }: { item: Accreditation }) {
  const v = VERIFICATION[a.verification_status];
  return (
    <Card title={`${a.hmo.name} accreditation`}>
      <div className="badges"><Badge tone={v?.tone}>{v?.label ?? a.verification_status}</Badge></div>
      {a.hmo.regulator_not_listed ? <Notice tone="warning">{NOT_ON_REGISTER}</Notice> : null}
      <p>{a.clinic_name} · {a.location_name}</p>
      <p className="muted">From {a.effective_from}{a.effective_until ? ` to ${a.effective_until}` : ''} · {a.documents.length} {a.documents.length === 1 ? 'document' : 'documents'}</p>
      <p><Link href={`/hmo-reviews/accreditations/${a.id}`}>Open the {a.hmo.name} accreditation from {a.effective_from}</Link></p>
    </Card>
  );
}

const CONSULTATION: Record<string, string> = { IN_PERSON: 'In person', ONLINE: 'Online', VIDEO: 'Video' };

function AcceptanceRow({ item: a, onDone, reload }: { item: Acceptance; onDone: (m: string) => void; reload: (error?: unknown) => void }) {
  const name = a.doctor_name;
  const v = VERIFICATION[a.verification_status];
  const waiting = a.verification_status === 'PENDING' || a.verification_status === 'SELF_REPORTED';
  return (
    <Card title={`${name} · ${a.hmo.name}`}>
      <div className="badges"><Badge tone={v?.tone}>{v?.label ?? a.verification_status}</Badge>{a.expired ? <Badge>Past end date</Badge> : null}</div>
      {a.hmo.regulator_not_listed ? <Notice tone="warning">{NOT_ON_REGISTER}</Notice> : null}
      <dl className="details">
        <dt>Plan</dt><dd>{a.plan?.name || 'All plans'}</dd>
        <dt>Clinic</dt><dd>{a.clinic_name ? `${a.clinic_name} · ${a.location_name}` : 'No clinic location'}</dd>
        <dt>Visit type</dt><dd>{CONSULTATION[a.consultation_type] ?? a.consultation_type}</dd>
        <dt>Dates</dt><dd>From {a.effective_from}{a.effective_until ? ` to ${a.effective_until}` : ''}</dd>
        <dt>Approval (LOA) needed</dt><dd>{a.loa_required === null ? 'Not known' : a.loa_required ? 'Yes' : 'No'}</dd>
        {a.review_note ? <><dt>Review note</dt><dd>{a.review_note}</dd></> : null}
      </dl>
      <ReviewActions id={a.id} subject={`${name}, ${a.hmo.name}`} canVerify={waiting} canReject={waiting || a.verification_status === 'VERIFIED'} reload={reload}
        onDone={(verdict) => onDone(verdict === 'verify' ? 'The acceptance was verified.' : 'The acceptance was rejected.')}
        send={async (verdict, note, key) => {
          const request = { params: { path: { id: a.id }, header: { 'Idempotency-Key': key } } };
          return unwrap(verdict === 'verify'
            ? await api.POST('/admin/hmo-reviews/acceptances/{id}/verify', { ...request, body: { note } })
            : await api.POST('/admin/hmo-reviews/acceptances/{id}/reject', { ...request, body: { note: note ?? '' } }));
        }} />
    </Card>
  );
}
