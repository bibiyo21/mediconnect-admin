'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { MergeForm, organizationBody, OrganizationInputs, useHmoWrite, WriteForm, type OrganizationFields, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, fieldError, unwrap } from '@/lib/api';
import { changedFields, hmoMessage, orNull, VERIFICATION, type Hmo, type Plan } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Done = (message: string) => void;

export default function HmoPage() {
  const { id } = useParams<{ id: string }>();
  const { data: hmo, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/admin/hmos/{id}', { params: { path: { id } } })) as Hmo, [id]);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [merging, setMerging] = useState(false);

  if (loading && !hmo) return <StateMessage state="loading" message="Loading organization" />;
  if (error || !hmo) return <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} />;

  const merged = hmo.status === 'MERGED';
  const done: Done = (text) => { setOutcome({ tone: 'success', text }); reload(); };
  const v = VERIFICATION[hmo.verification_status];

  return (
    <>
      <p><Link href="/hmos">← HMO directory</Link></p>
      <PageHeader title={hmo.canonical_name} description={hmo.legal_name || undefined} actions={<span className="badges"><Badge tone={v?.tone}>{v?.label ?? hmo.verification_status}</Badge>{hmo.status === 'ACTIVE' ? null : <Badge>{merged ? 'Merged' : 'Inactive'}</Badge>}</span>} />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {merged ? (
        <Notice>This organization was merged. <Link href={`/hmos/${hmo.merged_into_hmo_id}`}>Open the organization it moved into</Link>.</Notice>
      ) : (
        <>
          <Details key={hmo.updated_at ?? ''} hmo={hmo} onDone={done} reload={reload} />
          <Alias id={hmo.id} onDone={done} />
          <Plans hmoId={hmo.id} />
          <Card title="Merge">
            {merging ? (
              <MergeForm source={{ id: hmo.id, name: hmo.canonical_name }} destination={null} onMerged={() => { setMerging(false); done('The organizations were merged.'); }} onCancel={(unknown) => { setMerging(false); if (unknown) reload(); }} />
            ) : (
              <div><Button variant="danger" onClick={() => setMerging(true)}>Merge into another organization</Button></div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function Details({ hmo, onDone, reload }: { hmo: Hmo; onDone: Done; reload: () => void }) {
  const write = useHmoWrite();
  const [opened] = useState(() => ({
    form: {
      canonical_name: hmo.canonical_name, legal_name: hmo.legal_name ?? '', organization_type: hmo.organization_type, regulatory_status: hmo.regulatory_status,
      ic_license_number: hmo.ic_license_number ?? '', source_reference: hmo.source_reference ?? '', source_date: hmo.source_date ?? '',
    } as OrganizationFields,
    verification: hmo.verification_status,
    status: hmo.status,
  }));
  const [form, setForm] = useState<OrganizationFields>(opened.form);
  const [verification, setVerification] = useState(opened.verification);
  const [status, setStatus] = useState(opened.status);
  const save = () => {
    const body = changedFields(
      { ...organizationBody(opened.form), verification_status: opened.verification as 'VERIFIED', status: opened.status as 'ACTIVE' },
      { ...organizationBody(form), verification_status: verification as 'VERIFIED', status: status as 'ACTIVE' },
    );
    if (Object.keys(body).length === 0 && !write.pending) return onDone('Nothing was changed.');
    void write.send(`update:${hmo.id}`, body, async (key, b) => unwrap(await api.PATCH('/admin/hmos/{id}', { params: { path: { id: hmo.id } }, headers: { 'Idempotency-Key': key }, body: b })),
      { onDone: () => onDone('Organization saved.'), onRefused: reload });
  };

  return (
    <Card title="Details">
      <WriteForm write={write} label="Organization details" submitLabel="Save changes" onSubmit={save}>
        <OrganizationInputs value={form} onChange={setForm} error={write.error} />
        <div className="filters">
          <SelectField label="Verification" value={verification} onChange={(e) => setVerification(e.target.value)}>
            <option value="UNVERIFIED">Not verified</option><option value="PENDING">Waiting for review</option><option value="VERIFIED">Verified</option><option value="REJECTED">Rejected</option>
          </SelectField>
          <SelectField label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option>
          </SelectField>
        </div>
      </WriteForm>
    </Card>
  );
}

function Alias({ id, onDone }: { id: string; onDone: Done }) {
  const write = useHmoWrite();
  const [name, setName] = useState('');
  const [type, setType] = useState('BRAND');
  return (
    <Card title="Other names">
      <WriteForm write={write} label="Add another name" submitLabel="Add name"
        onSubmit={() => void write.send(`alias:${id}`, { alias_name: name.trim(), alias_type: type as 'BRAND' }, async (key, body) =>
          unwrap(await api.POST('/admin/hmos/{id}/aliases', { params: { path: { id } }, headers: { 'Idempotency-Key': key }, body })),
        { onDone: () => { onDone(`Added the name ${name.trim()}.`); setName(''); } })}>
        <div className="filters">
          <TextField label="Other name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError(write.error, 'alias_name')} required />
          <SelectField label="Kind of name" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="BRAND">Brand</option><option value="ABBREVIATION">Abbreviation</option><option value="LEGAL_VARIANT">Legal variant</option><option value="COMMON_MISSPELLING">Common misspelling</option>
          </SelectField>
        </div>
      </WriteForm>
    </Card>
  );
}

function Plans({ hmoId }: { hmoId: string }) {
  const { data, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/admin/hmos/{id}/plans', { params: { path: { id: hmoId } } })) as Plan[], [hmoId]);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const saved = (text: string) => { setEditing(null); setMessage(text); reload(); };
  const close = (unknown: boolean) => { setEditing(null); if (unknown) reload(); };

  return (
    <Card title="Plans">
      {message ? <Notice tone="success">{message}</Notice> : null}
      {loading && !data ? <StateMessage state="loading" message="Loading plans" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      {!error && data && data.length === 0 ? <StateMessage state="empty" message="No plans recorded yet." /> : null}
      {data?.map((p) => (
        <div className="doc" key={p.id}>
          <div className="doc__head">
            <h3 className="doc__title">{p.name}{p.code ? ` (${p.code})` : ''}</h3>
            <Badge tone={VERIFICATION[p.verification_status]?.tone}>{VERIFICATION[p.verification_status]?.label ?? p.verification_status}</Badge>
          </div>
          {editing === p.id ? (
            <PlanForm hmoId={hmoId} plan={p} onSaved={saved} onCancel={close} />
          ) : (
            <div><Button variant="secondary" onClick={() => { setEditing(p.id); setMessage(null); }} aria-label={`Edit plan ${p.name}`}>Edit plan</Button></div>
          )}
          <Benefits hmoId={hmoId} plan={p} onChanged={reload} />
        </div>
      ))}
      {editing === 'new' ? <PlanForm hmoId={hmoId} onSaved={saved} onCancel={close} /> : (
        <div><Button variant="secondary" onClick={() => { setEditing('new'); setMessage(null); }}>Add a plan</Button></div>
      )}
    </Card>
  );
}

function PlanForm({ hmoId, plan, onSaved, onCancel }: { hmoId: string; plan?: Plan; onSaved: (m: string) => void; onCancel: (unknown: boolean) => void }) {
  const write = useHmoWrite();
  const [opened] = useState(() => ({
    plan_name: plan?.name ?? '', plan_code: plan?.code ?? '', plan_category: plan?.category ?? '', coverage_type: plan?.coverage_type ?? '',
    effective_from: plan?.effective_from ?? '', effective_until: plan?.effective_until ?? '', consultation_limit: plan?.consultation_limit?.toString() ?? '',
    copay_rule: plan?.copay_rule ?? '', loa_required: plan?.loa_required === true ? 'true' : plan?.loa_required === false ? 'false' : '',
    eligibility_notes: plan?.eligibility_notes ?? '', verification_status: plan?.verification_status ?? 'UNVERIFIED', source_reference: '',
  }));
  const [f, setF] = useState(opened);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const err = (k: keyof typeof f) => fieldError(write.error, k);

  const toBody = (f: typeof opened) => ({
      plan_name: f.plan_name.trim(), plan_code: orNull(f.plan_code), plan_category: (f.plan_category || null) as 'CORPORATE' | null, coverage_type: orNull(f.coverage_type),
      effective_from: orNull(f.effective_from), effective_until: orNull(f.effective_until), consultation_limit: f.consultation_limit === '' ? null : Number(f.consultation_limit),
      copay_rule: orNull(f.copay_rule), loa_required: f.loa_required === '' ? null : f.loa_required === 'true', eligibility_notes: orNull(f.eligibility_notes),
      verification_status: f.verification_status as 'VERIFIED', ...(f.source_reference.trim() ? { source_reference: f.source_reference.trim() } : {}),
  });

  const submit = () => {
    // A new plan sends everything; an edit sends only what was changed here.
    const full = toBody(f);
    const body = plan ? changedFields(toBody(opened), full) : full;
    if (Object.keys(body).length === 0 && !write.pending) return onSaved('Nothing was changed.');
    void write.send(`plan:${plan?.id ?? 'new'}`, body as typeof full, async (key, b) => unwrap(plan
      ? await api.PATCH('/admin/hmos/{id}/plans/{planId}', { params: { path: { id: hmoId, planId: plan.id } }, headers: { 'Idempotency-Key': key }, body: b })
      : await api.POST('/admin/hmos/{id}/plans', { params: { path: { id: hmoId } }, headers: { 'Idempotency-Key': key }, body: b })),
    { onDone: () => onSaved(`Saved the plan ${full.plan_name}.`) });
  };

  return (
    <WriteForm write={write} label={plan ? `Edit plan ${plan.name}` : 'New plan'} submitLabel="Save plan" onSubmit={submit} onCancel={onCancel}>
      <div className="filters">
        <TextField label="Plan name" value={f.plan_name} onChange={set('plan_name')} error={err('plan_name')} required />
        <TextField label="Plan code (optional)" value={f.plan_code} onChange={set('plan_code')} error={err('plan_code')} />
        <SelectField label="Category" value={f.plan_category} onChange={set('plan_category')}>
          <option value="">Not set</option><option value="CORPORATE">Corporate</option><option value="INDIVIDUAL">Individual</option>
        </SelectField>
        <TextField label="Coverage type (optional)" value={f.coverage_type} onChange={set('coverage_type')} error={err('coverage_type')} />
        <TextField label="Starts (optional)" type="date" value={f.effective_from} onChange={set('effective_from')} error={err('effective_from')} />
        <TextField label="Ends (optional)" type="date" value={f.effective_until} onChange={set('effective_until')} error={err('effective_until')} />
        <TextField label="Consultation limit (optional)" type="number" min={0} value={f.consultation_limit} onChange={set('consultation_limit')} error={err('consultation_limit')} />
        <TextField label="Co-pay rule (optional)" value={f.copay_rule} onChange={set('copay_rule')} error={err('copay_rule')} />
        <SelectField label="Approval (LOA) needed" value={f.loa_required} onChange={set('loa_required')}>
          <option value="">Not known</option><option value="true">Yes</option><option value="false">No</option>
        </SelectField>
        <TextField label="Eligibility notes (optional)" value={f.eligibility_notes} onChange={set('eligibility_notes')} error={err('eligibility_notes')} />
        <SelectField label="Plan verification" value={f.verification_status} onChange={set('verification_status')}>
          <option value="UNVERIFIED">Not verified</option><option value="PENDING">Waiting for review</option><option value="VERIFIED">Verified (shown to patients)</option><option value="REJECTED">Rejected</option>
        </SelectField>
        <TextField label="Source" hint="Needed to verify. Leave blank to keep the current one." value={f.source_reference} onChange={set('source_reference')} error={err('source_reference')} />
      </div>
    </WriteForm>
  );
}

function Benefits({ hmoId, plan, onChanged }: { hmoId: string; plan: Plan; onChanged: () => void }) {
  const add = useHmoWrite();
  const remove = useHmoWrite();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [f, setF] = useState({ benefit_type: '', description: '', source_reference: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  return (
    <details>
      <summary>Benefits ({plan.benefits.length})</summary>
      {remove.error ? <Notice tone="error">{hmoMessage(remove.error)}</Notice> : null}
      <ul className="settings-list">
        {plan.benefits.map((b) => (
          <li key={b.id}>
            <span>{b.benefit_type}: {b.description}</span>
            {confirming === b.id ? (
              <span className="row-actions">
                <Button variant="danger" loading={remove.busy} aria-label={`Confirm removing benefit ${b.benefit_type} from ${plan.name}`}
                  onClick={() => void remove.send(`remove:${b.id}`, null, async () =>
                    unwrap(await api.DELETE('/admin/hmos/{id}/plans/{planId}/benefits/{benefitId}', { params: { path: { id: hmoId, planId: plan.id, benefitId: b.id } } })),
                  { onDone: () => { setConfirming(null); onChanged(); }, onRefused: onChanged })}>Confirm removal</Button>
                <Button variant="secondary" disabled={remove.busy} onClick={() => setConfirming(null)}>Keep</Button>
              </span>
            ) : (
              <Button variant="ghost" aria-label={`Remove benefit ${b.benefit_type} from ${plan.name}`} onClick={() => setConfirming(b.id)}>Remove</Button>
            )}
          </li>
        ))}
      </ul>
      {open ? (
        <WriteForm write={add} label={`New benefit of ${plan.name}`} submitLabel="Add benefit" onCancel={(unknown) => { setOpen(false); if (unknown) onChanged(); }}
          onSubmit={() => void add.send(`benefit:${plan.id}`, { benefit_type: f.benefit_type.trim(), description: f.description.trim(), source_reference: f.source_reference.trim() }, async (key, body) =>
            unwrap(await api.POST('/admin/hmos/{id}/plans/{planId}/benefits', { params: { path: { id: hmoId, planId: plan.id } }, headers: { 'Idempotency-Key': key }, body })),
          { onDone: () => { setOpen(false); setF({ benefit_type: '', description: '', source_reference: '' }); onChanged(); } })}>
          <div className="filters">
            <TextField label="Benefit" value={f.benefit_type} onChange={set('benefit_type')} error={fieldError(add.error, 'benefit_type')} required />
            <TextField label="What it covers" value={f.description} onChange={set('description')} error={fieldError(add.error, 'description')} required />
            <TextField label="Source" value={f.source_reference} onChange={set('source_reference')} error={fieldError(add.error, 'source_reference')} required />
          </div>
        </WriteForm>
      ) : <div><Button variant="secondary" onClick={() => setOpen(true)} aria-label={`Add a benefit to ${plan.name}`}>Add a benefit</Button></div>}
    </details>
  );
}
