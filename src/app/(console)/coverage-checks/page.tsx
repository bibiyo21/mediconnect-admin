'use client';

import { useState } from 'react';
import { useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, ApiError, fieldError, formatDateTime, unwrap } from '@/lib/api';
import type { ClinicDetail, ClinicSummary } from '@/lib/clinics';
import { COVERAGE, coverageBody, hmoMessage, type CoverageCheck } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; per_page: number; total: number };
const FILTERS = ['PENDING', 'UNAVAILABLE', 'VERIFIED', 'REJECTED'] as const;

export default function CoverageChecks() {
  const clinics = useLoad(async () => unwrap(await api.GET('/me/clinics')) as ClinicSummary[], []);
  const [clinicId, setClinicId] = useState('');
  const chosen = clinicId || clinics.data?.[0]?.id || '';

  return (
    <>
      <PageHeader title="Coverage checks" description="Ask the HMO, then record the answer. Your answer never cancels or changes a visit." />
      {clinics.loading && !clinics.data ? <StateMessage state="loading" message="Loading your clinics" /> : null}
      {clinics.error ? <StateMessage state="error" message={hmoMessage(clinics.error)} onRetry={clinics.reload} /> : null}
      {clinics.data && clinics.data.length === 0 ? <StateMessage state="empty" message="You are not assigned to a clinic." /> : null}
      {clinics.data && clinics.data.length > 1 ? (
        <div className="filters">
          <SelectField label="Clinic" value={chosen} onChange={(e) => setClinicId(e.target.value)}>
            {clinics.data.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        </div>
      ) : null}
      {chosen ? <ClinicQueue key={chosen} clinicId={chosen} /> : null}
    </>
  );
}

function ClinicQueue({ clinicId }: { clinicId: string }) {
  const clinic = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId } } })) as ClinicDetail, [clinicId]);
  const [locationId, setLocationId] = useState('');
  const chosen = locationId || clinic.data?.locations[0]?.id || '';

  if (clinic.loading && !clinic.data) return <StateMessage state="loading" message="Loading locations" />;
  if (clinic.error || !clinic.data) return <StateMessage state="error" message={hmoMessage(clinic.error)} onRetry={clinic.reload} />;
  if (!chosen) return <StateMessage state="empty" message="This clinic has no locations yet." />;
  return <Queue key={chosen} locations={clinic.data.locations} locationId={chosen} onLocation={setLocationId} />;
}

function Queue({ locations, locationId, onLocation }: { locations: ClinicDetail['locations']; locationId: string; onLocation: (id: string) => void }) {
  const [status, setStatus] = useState<(typeof FILTERS)[number]>('PENDING');
  const [page, setPage] = useState(1);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/hmos/coverage-checks', { params: { query: { clinic_location_id: locationId, status, page } } });
    return { status, rows: unwrap(result) as CoverageCheck[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [locationId, status, page]);
  const current = data?.status === status ? data : null;
  const timezone = locations.find((l) => l.id === locationId)?.timezone ?? 'Asia/Manila';

  return (
    <>
      <div className="filters">
        <SelectField label="Location" value={locationId} onChange={(e) => onLocation(e.target.value)}>
          {locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </SelectField>
        <SelectField label="Show" value={status} onChange={(e) => { setStatus(e.target.value as typeof status); setPage(1); setOutcome(null); }}>
          {FILTERS.map((s) => <option key={s} value={s}>{COVERAGE[s].label}</option>)}
        </SelectField>
        <Button variant="secondary" onClick={reload} loading={loading && Boolean(data)}>Refresh</Button>
      </div>
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {loading && !current ? <StateMessage state="loading" message="Loading coverage checks" /> : null}
      {error ? <StateMessage state="error" message={error instanceof ApiError && error.status === 403 ? 'You are not assigned to this location. Choose another location.' : hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale && current !== null}>
        {!error && current && current.rows.length === 0 ? <StateMessage state="empty" message="No coverage checks here." /> : null}
        {!error ? current?.rows.map((c) => (
          // The time is part of the key: a moved visit gets a fresh, closed form.
          <Check key={`${c.id}:${c.appointment?.starts_at ?? ''}`} check={c} timezone={timezone} reload={reload}
            onDone={(text) => { setOutcome({ tone: 'success', text }); reload(); }}
            onRefused={(text) => { setOutcome({ tone: 'warning', text }); reload(); }} />
        )) : null}
      </Results>
      {!error && current?.meta && (current.rows.length > 0 || page > 1) ? (
        <Pagination page={current.meta.page} lastPage={Math.ceil(current.meta.total / current.meta.per_page)} total={current.meta.total} onPage={setPage} busy={stale} />
      ) : null}
    </>
  );
}

function Check({ check: c, timezone, reload, onDone, onRefused }: { check: CoverageCheck; timezone: string; reload: () => void; onDone: (m: string) => void; onRefused: (m: string) => void }) {
  const write = useHmoWrite();
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState('');
  const [loa, setLoa] = useState('');
  const [notes, setNotes] = useState('');
  const [missing, setMissing] = useState(false);
  const visit = c.appointment ? `Visit ${c.appointment.reference_code}` : `Walk-in number ${c.walk_in?.queue_number}`;
  const answerable = (c.status === 'PENDING' || c.status === 'UNAVAILABLE') && !c.self_pay_consented;

  const submit = () => {
    if (!answer || (answer === 'VERIFIED' && c.loa_required && !loa.trim())) return setMissing(true);
    setMissing(false);
    const body = coverageBody(c, answer as 'VERIFIED', loa, notes);
    void write.send(`decide:${c.id}`, body, async (key, b) => unwrap(await api.PATCH('/hmos/coverage-checks/{id}', { params: { path: { id: c.id }, header: { 'Idempotency-Key': key } }, body: b })), {
      onDone: () => {
        setOpen(false);
        setAnswer('');
        setLoa('');
        setNotes('');
        onDone(`${visit}: answer recorded.`);
      },
      onRefused: (error) => onRefused(`${visit} was not changed: ${hmoMessage(error)} The list has been read again.`),
    });
  };

  return (
    <Card title={visit}>
      <div className="badges"><Badge tone={COVERAGE[c.status]?.tone}>{COVERAGE[c.status]?.label ?? c.status}</Badge>{c.self_pay_consented ? <Badge tone="info">Patient will pay</Badge> : null}</div>
      <dl className="details">
        <dt>Patient</dt><dd>{c.patient.first_name} {c.patient.last_name}</dd>
        {c.appointment ? <><dt>Time</dt><dd>{formatDateTime(c.appointment.starts_at, timezone)} ({timezone})</dd></> : null}
        <dt>HMO</dt><dd>{c.hmo_name}</dd>
        <dt>Plan</dt><dd>{c.plan_name ?? '—'}</dd>
        <dt>Card number</dt><dd className="mono">{c.membership_number_masked ?? '—'}</dd>
        <dt>Approval (LOA) needed</dt><dd>{c.loa_required === null ? 'Not known' : c.loa_required ? 'Yes' : 'No'}</dd>
      </dl>
      {c.blocking_reason ? <Notice tone="warning">Coverage cannot be confirmed for this visit as it stands. {c.blocking_reason.message} Check this before you call the HMO.</Notice> : null}
      {!answerable ? null : open ? (
        <WriteForm write={write} label={`Answer for ${visit}`} submitLabel="Record answer" onSubmit={submit} onCancel={(unknown) => { setOpen(false); if (unknown) reload(); }}>
          <SelectField label="What the HMO said" value={answer} onChange={(e) => setAnswer(e.target.value)}>
            <option value="">Choose an answer</option>
            <option value="VERIFIED">Covered for this visit</option>
            <option value="REJECTED">Not covered</option>
            <option value="UNAVAILABLE">Could not reach the HMO</option>
          </SelectField>
          {missing && !answer ? <p className="field__error" role="alert">Choose an answer.</p> : null}
          {answer === 'REJECTED' || answer === 'UNAVAILABLE' ? <p className="muted">{c.appointment ? 'The visit stays booked. The patient is told and can choose to pay or cancel.' : 'The patient keeps their place in the queue.'}</p> : null}
          {answer === 'VERIFIED' ? (
            <TextField label={c.loa_required ? 'Approval (LOA) reference' : 'Approval (LOA) reference (optional)'} value={loa} maxLength={100} onChange={(e) => setLoa(e.target.value)}
              error={fieldError(write.error, 'loa_reference') ?? (missing && c.loa_required && !loa.trim() ? 'This HMO needs an LOA reference.' : undefined)} />
          ) : null}
          <TextField label="Note (optional)" hint="Administrative only. No health information." value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} error={fieldError(write.error, 'notes')} />
        </WriteForm>
      ) : (
        <div><Button onClick={() => setOpen(true)} aria-label={`Record answer for ${visit}`}>Record answer</Button></div>
      )}
    </Card>
  );
}
