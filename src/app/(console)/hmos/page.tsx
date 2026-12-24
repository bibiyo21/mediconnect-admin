'use client';

import Link from 'next/link';
import { useState } from 'react';
import { EMPTY_ORGANIZATION, HMO_TABS, organizationBody, OrganizationInputs, Tabs, useHmoWrite, WriteForm } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, unwrap } from '@/lib/api';
import { hmoMessage, VERIFICATION, type Hmo } from '@/lib/hmos';
import { useDebounced } from '@/lib/useDebounced';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };

export default function HmoDirectory() {
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [verification, setVerification] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);

  const typed = q.trim();
  const term = useDebounced(typed);

  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/hmos', { params: { query: {
      page, per_page: 25,
      ...(term ? { q: term } : {}),
      ...(status ? { status: status as 'ACTIVE' } : {}),
      ...(verification ? { verification_status: verification as 'VERIFIED' } : {}),
    } } });
    return { rows: unwrap(result) as Hmo[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [term, status, verification, page]);
  // Also while the search box waits for typing to stop.
  const outdated = stale || (data !== null && typed !== term);

  return (
    <>
      <PageHeader title="HMO directory" description="Only active, verified organizations are shown to patients." actions={adding ? undefined : <Button onClick={() => { setAdding(true); setAdded(null); }}>Add organization</Button>} />
      <Tabs label="HMO sections" items={HMO_TABS} />
      {added ? <Notice tone="success">{added}</Notice> : null}
      {adding ? <NewOrganization onClose={(changed) => { setAdding(false); if (changed) reload(); }} onAdded={(name) => { setAdding(false); setAdded(`Added ${name}.`); reload(); }} /> : null}

      <div className="filters">
        <TextField label="Search by name" value={q} maxLength={100} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">Any</option><option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option><option value="MERGED">Merged</option>
        </SelectField>
        <SelectField label="Verification" value={verification} onChange={(e) => { setVerification(e.target.value); setPage(1); }}>
          <option value="">Any</option><option value="UNVERIFIED">Not verified</option><option value="PENDING">Waiting for review</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option>
        </SelectField>
      </div>

      {loading && !data ? <StateMessage state="loading" message="Loading organizations" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={outdated}>
        {!error && data && data.rows.length === 0 ? <StateMessage state="empty" message="No organization matches." /> : null}
        {!error && data && data.rows.length > 0 ? (
          <Card>
            <ul className="settings-list">
              {data.rows.map((h) => (
                <li key={h.id}>
                  <Link href={`/hmos/${h.id}`}>{h.canonical_name}</Link>
                  <span className="badges">
                    <Badge tone={VERIFICATION[h.verification_status]?.tone}>{VERIFICATION[h.verification_status]?.label ?? h.verification_status}</Badge>
                    {h.status === 'ACTIVE' ? null : <Badge>{h.status === 'MERGED' ? 'Merged' : 'Inactive'}</Badge>}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </Results>
      {!error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={outdated} /> : null}
    </>
  );
}

function NewOrganization({ onClose, onAdded }: { onClose: (changed: boolean) => void; onAdded: (name: string) => void }) {
  const write = useHmoWrite();
  const [form, setForm] = useState(EMPTY_ORGANIZATION);
  const [verify, setVerify] = useState('false');
  return (
    <Card title="Add organization">
      <WriteForm write={write} label="Add organization" submitLabel="Save organization" onCancel={onClose}
        onSubmit={() => void write.send('create', { ...organizationBody(form), verify: verify === 'true' }, async (key, body) =>
          unwrap(await api.POST('/admin/hmos', { params: { header: { 'Idempotency-Key': key } }, body })), { onDone: () => onAdded(form.canonical_name.trim()) })}>
        <OrganizationInputs value={form} onChange={setForm} error={write.error} />
        <SelectField label="Verify now" value={verify} onChange={(e) => setVerify(e.target.value)}>
          <option value="false">No, keep it hidden from patients</option>
          <option value="true">Yes, I checked the source</option>
        </SelectField>
      </WriteForm>
    </Card>
  );
}
