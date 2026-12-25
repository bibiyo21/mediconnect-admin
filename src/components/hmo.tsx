'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Button, Notice, SelectField, TextField } from '@/components/ui';
import { api, fieldError, unwrap } from '@/lib/api';
import { hmoMessage, mergeSummary, isRefusal, ORGANIZATION_TYPES, orNull, pickerOptions, REGULATORY, type OrganizationForm, type Ref, type Tone } from '@/lib/hmos';
import { useDebounced } from '@/lib/useDebounced';
import { useLoad } from '@/lib/useLoad';
import { useGuardedWrite } from '@/lib/useGuardedWrite';

/**
 * One guarded HMO write (Idempotency-Key and step-up from useGuardedWrite).
 * `onRefused` runs when the server says the record changed, so the caller can read it again.
 */
export function useHmoWrite() {
  const { run, busy, pending, discard } = useGuardedWrite();
  const [error, setError] = useState<unknown>(null);

  async function send<B, T>(
    kind: string,
    body: B,
    call: (key: string, body: B) => Promise<T>,
    { onDone, onRefused }: { onDone: (value: T) => void; onRefused?: (error: unknown) => void },
  ): Promise<void> {
    setError(null);
    const result = await run(kind, body, call);
    if (result.ok) return onDone(result.value);
    if (result.skipped) return;
    setError(result.error);
    if (isRefusal(result.error)) onRefused?.(result.error);
  }

  return { send, busy, pending: Boolean(pending), error, discard, reset: () => { setError(null); discard(); } };
}

export type HmoWrite = ReturnType<typeof useHmoWrite>;

/** A form for one write. While the outcome is unknown the fields are locked: a retry repeats the same request. */
export function WriteForm({ write, label, submitLabel, danger = false, locked = false, describe = hmoMessage, onSubmit, onCancel, children }: {
  write: HmoWrite;
  /** Accessible name of the form. */
  label: string;
  submitLabel: string;
  danger?: boolean;
  /** The caller is reading something the form will be rebuilt from: no typing or saving until then. Cancel stays. */
  locked?: boolean;
  /** The words for a failed send, where the server's own are not fit to show. */
  describe?: (error: unknown) => string;
  onSubmit: () => void;
  /** Gets true when a sent request has no answer yet, so the caller reads the record again. */
  onCancel?: (unknown: boolean) => void;
  children?: ReactNode;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  return (
    <form className="stack" aria-label={label} onSubmit={submit} noValidate>
      {write.pending ? <Notice tone="warning">We do not know if this went through. Trying again sends the same request, so it cannot be done twice.</Notice> : null}
      {write.error ? <Notice tone="error">{describe(write.error)}</Notice> : null}
      <fieldset className="plain-fieldset stack" disabled={write.busy || write.pending || locked}>
        {children}
      </fieldset>
      <div className="row-actions">
        <Button type="submit" variant={danger ? 'danger' : 'primary'} loading={write.busy} disabled={locked}>{write.pending ? 'Try again' : submitLabel}</Button>
        {onCancel ? (
          <Button type="button" variant="secondary" disabled={write.busy} onClick={() => { const unknown = write.pending; write.reset(); onCancel(unknown); }}>
            {write.pending ? 'Close and check' : 'Cancel'}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Search the verified organizations by name and choose one. Suggestions are listed first; nothing is chosen for you. */
export function HmoPicker({ label, value, onChange, error, suggestions = [], exclude }: {
  label: string;
  value: string;
  onChange: (id: string, name: string) => void;
  error?: string;
  suggestions?: Ref[];
  exclude?: string;
}) {
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Ref | null>(null);
  const term = useDebounced(q.trim());
  const { data, error: loadError, loading } = useLoad(
    async () => (unwrap(await api.GET('/hmos', { params: { query: { per_page: 50, ...(term ? { q: term } : {}) } } })) as unknown as Ref[]),
    [term],
  );
  const options = pickerOptions(data ?? [], suggestions, chosen, value, exclude);
  const choose = (id: string) => {
    const option = options.find((h) => h.id === id) ?? null;
    setChosen(option);
    onChange(id, option?.name ?? '');
  };
  return (
    <div className="filters">
      <TextField label={`Search by name (${label})`} value={q} maxLength={100} onChange={(e) => setQ(e.target.value)} />
      <div className="field">
        <SelectField label={label} value={value} onChange={(e) => choose(e.target.value)}>
          <option value="">{loading && !data ? 'Loading…' : options.length === 0 ? 'No verified organization found' : 'Choose an organization'}</option>
          {options.map((h) => <option key={h.id} value={h.id}>{h.regulator_not_listed ? `${h.name} (not listed by the regulator)` : h.name}</option>)}
        </SelectField>
        {error ? <p className="field__error" role="alert">{error}</p> : null}
        {loadError ? <p className="field__error" role="alert">{hmoMessage(loadError)}</p> : null}
      </div>
    </div>
  );
}

export const EMPTY_ORGANIZATION = {
  canonical_name: '', legal_name: '', organization_type: 'HMO', regulatory_status: 'UNKNOWN', ic_license_number: '', source_reference: '', source_date: '',
};
export type OrganizationFields = typeof EMPTY_ORGANIZATION;

export function organizationBody(f: OrganizationFields): OrganizationForm {
  return {
    canonical_name: f.canonical_name.trim(),
    legal_name: orNull(f.legal_name),
    organization_type: f.organization_type as OrganizationForm['organization_type'],
    regulatory_status: f.regulatory_status as OrganizationForm['regulatory_status'],
    ic_license_number: orNull(f.ic_license_number),
    source_reference: orNull(f.source_reference),
    source_date: orNull(f.source_date),
  };
}

export function OrganizationInputs({ value, onChange, error }: { value: OrganizationFields; onChange: (v: OrganizationFields) => void; error: unknown }) {
  const set = (k: keyof OrganizationFields) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value });
  const err = (k: keyof OrganizationFields) => fieldError(error, k);
  return (
    <div className="filters">
      <TextField label="Name" value={value.canonical_name} onChange={set('canonical_name')} error={err('canonical_name')} required />
      <TextField label="Legal name (optional)" value={value.legal_name} onChange={set('legal_name')} error={err('legal_name')} />
      <SelectField label="Type" value={value.organization_type} onChange={set('organization_type')}>
        {Object.entries(ORGANIZATION_TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </SelectField>
      <SelectField label="Regulator listing" value={value.regulatory_status} onChange={set('regulatory_status')}>
        {Object.entries(REGULATORY).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </SelectField>
      <TextField label="Insurance Commission licence number (optional)" value={value.ic_license_number} onChange={set('ic_license_number')} error={err('ic_license_number')} />
      <TextField label="Source" hint="Where this information comes from. Needed to verify." value={value.source_reference} onChange={set('source_reference')} error={err('source_reference')} />
      <TextField label="Source date (optional)" type="date" value={value.source_date} onChange={set('source_date')} error={err('source_date')} />
    </div>
  );
}

/** Merge one organization into another: reason, step-up and an Idempotency-Key. */
export function MergeForm({ source, destination, onMerged, onCancel }: { source: Ref; destination: Ref | null; onMerged: (summary: string) => void; onCancel: (unknown: boolean) => void }) {
  const write = useHmoWrite();
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<Ref | null>(null);
  const [missing, setMissing] = useState(false);
  const into = destination ?? picked;

  const submit = () => {
    if (!into || reason.trim().length < 10) return setMissing(true);
    setMissing(false);
    void write.send(`merge:${source.id}`, { destination_hmo_id: into.id, reason: reason.trim() }, async (key, body) =>
      unwrap(await api.POST('/admin/hmos/{id}/merge', { params: { path: { id: source.id }, header: { 'Idempotency-Key': key } }, body })), { onDone: (merged) => onMerged(mergeSummary(merged.moved_counts)) });
  };

  return (
    <WriteForm write={write} label={`Merge ${source.name}`} submitLabel="Merge organizations" danger onSubmit={submit} onCancel={onCancel}>
      <p>
        <strong>{source.name}</strong> moves into {into ? <strong>{into.name}</strong> : 'the organization you choose'}. Its names, plans, patient cards,
        acceptances and accreditations move across. This cannot be undone here.
      </p>
      {destination ? null : <HmoPicker label="Merge into" value={picked?.id ?? ''} onChange={(id, name) => setPicked(id ? { id, name } : null)} exclude={source.id} error={fieldError(write.error, 'destination_hmo_id') ?? (missing && !picked ? 'Choose an organization.' : undefined)} />}
      <TextField label="Reason" hint="Kept in the audit log. At least 10 characters." value={reason} maxLength={1000} required onChange={(e) => setReason(e.target.value)}
        error={fieldError(write.error, 'reason') ?? (missing && reason.trim().length < 10 ? 'Give a reason of at least 10 characters.' : undefined)} />
    </WriteForm>
  );
}

export function Tabs({ label, items }: { label: string; items: { href: string; label: string }[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label={label} className="row-actions">
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={pathname === i.href ? 'page' : undefined} className={pathname === i.href ? 'nav-link nav-link--current' : 'nav-link'}>{i.label}</Link>
      ))}
    </nav>
  );
}

export const HMO_TABS = [
  { href: '/hmos', label: 'Directory' },
  { href: '/hmos/submissions', label: 'Submissions' },
  { href: '/hmos/duplicates', label: 'Possible duplicates' },
  { href: '/hmos/imports', label: 'Register import' },
];

export type Outcome = { tone: Exclude<Tone, 'neutral'>; text: string } | null;
