'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { DoctorAcceptances } from '@/components/DoctorAcceptances';
import { HmoPicker, useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, PageHeader, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, ApiError, fieldError, unwrap } from '@/lib/api';
import type { ClinicDetail } from '@/lib/clinics';
import { DOCUMENT_TYPES, SCAN } from '@/lib/hmo-documents';
import { hmoMessage, NOT_ON_REGISTER, orNull, VERIFICATION, type Accreditation } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

export default function ClinicAccreditations() {
  const { id } = useParams<{ id: string }>();
  const { data: clinic, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId: id } } })) as ClinicDetail, [id]);
  const [locationId, setLocationId] = useState('');

  if (loading && !clinic) return <StateMessage state="loading" message="Loading clinic" />;
  if (error || !clinic) return <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} />;
  const location = clinic.locations.find((l) => l.id === locationId) ?? clinic.locations[0];

  return (
    <>
      <p><Link href={`/clinics/${id}`}>← {clinic.name}</Link></p>
      <PageHeader title="HMO accreditation" description="Submit each location's accreditation with its proof, and the HMOs its doctors accept. Patients see them only after MediConnect verifies them." />
      {!location ? <StateMessage state="empty" message="This clinic has no locations yet." /> : (
        <>
          <div className="filters">
            <SelectField label="Location" value={location.id} onChange={(e) => setLocationId(e.target.value)}>
              {clinic.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
          </div>
          <LocationAccreditations key={location.id} clinicId={id} locationId={location.id} />
          <DoctorAcceptances key={`acceptances-${location.id}`} clinicId={id} locationId={location.id} />
        </>
      )}
    </>
  );
}

const EMPTY = { hmo_id: '', reference: '', from: '', until: '' };

function LocationAccreditations({ clinicId, locationId }: { clinicId: string; locationId: string }) {
  const path = { clinicId, locationId };
  const { data, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/locations/{locationId}/hmo-accreditations', { params: { path } })) as Accreditation[], [clinicId, locationId]);
  const write = useHmoWrite();
  const [form, setForm] = useState(EMPTY);
  const [missing, setMissing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const submit = () => {
    if (!form.hmo_id || !form.from) return setMissing(true);
    setMissing(false);
    setOutcome(null);
    const body = { hmo_id: form.hmo_id, accreditation_reference: orNull(form.reference), effective_from: form.from, effective_until: orNull(form.until) };
    void write.send('submit', body, async (key, b) => unwrap(await api.POST('/clinics/{clinicId}/locations/{locationId}/hmo-accreditations', { params: { path, header: { 'Idempotency-Key': key } }, body: b })),
      { onDone: () => { setForm(EMPTY); setOutcome({ tone: 'success', text: 'Submitted. Now add the proof document below.' }); reload(); }, onRefused: reload });
  };

  return (
    <>
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {loading && !data ? <StateMessage state="loading" message="Loading accreditations" /> : null}
      {error ? <StateMessage state="error" message={error instanceof ApiError && error.status === 403 ? 'You are not assigned to this location. Choose another location.' : hmoMessage(error)} onRetry={reload} /> : null}
      {!error && data && data.length === 0 ? <StateMessage state="empty" message="No accreditations submitted for this location." /> : null}
      {!error ? data?.map((a) => <Item key={a.id} path={path} item={a} reload={reload} onDone={(text, tone = 'success') => { setOutcome({ tone, text }); reload(); }} />) : null}
      {error ? null : (
        <Card title="Submit an accreditation">
          <WriteForm write={write} label="Submit an accreditation" submitLabel="Submit for verification" onSubmit={submit}>
            <HmoPicker label="HMO" value={form.hmo_id} onChange={(hmo_id) => setForm({ ...form, hmo_id })} error={fieldError(write.error, 'hmo_id') ?? (missing && !form.hmo_id ? 'Choose the HMO.' : undefined)} />
            <div className="filters">
              <TextField label="Accreditation reference (optional)" value={form.reference} maxLength={100} onChange={(e) => setForm({ ...form, reference: e.target.value })} error={fieldError(write.error, 'accreditation_reference')} />
              <TextField label="Valid from" type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} error={fieldError(write.error, 'effective_from') ?? (missing && !form.from ? 'Enter the start date.' : undefined)} required />
              <TextField label="Valid until (optional)" type="date" value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} error={fieldError(write.error, 'effective_until')} />
            </div>
          </WriteForm>
        </Card>
      )}
    </>
  );
}

function Item({ path, item: a, reload, onDone }: { path: { clinicId: string; locationId: string }; item: Accreditation; reload: () => void; onDone: (m: string, tone?: 'success' | 'warning') => void }) {
  const upload = useHmoWrite();
  const end = useHmoWrite();
  const [type, setType] = useState('ACCREDITATION_LETTER');
  const [file, setFile] = useState<File | null>(null);
  const [missing, setMissing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const v = VERIFICATION[a.verification_status];
  const open = a.verification_status === 'PENDING' || a.verification_status === 'VERIFIED';

  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    if (!file) return setMissing(true);
    setMissing(false);
    const body = new FormData();
    body.set('document_type', type);
    body.set('file', file);
    void upload.send(`upload:${a.id}`, body, async (_key, data) => unwrap(await api.POST('/clinics/{clinicId}/locations/{locationId}/hmo-accreditations/{id}/documents', {
      params: { path: { ...path, id: a.id } }, body: data as never, bodySerializer: (b) => b as unknown as FormData,
    })), { onDone: () => { formElement.reset(); setFile(null); onDone('Document uploaded. It is scanned before anyone can open it.'); }, onRefused: reload });
  };

  // An upload has no Idempotency-Key on the server, so an unanswered one is checked, never blindly sent again.
  const check = () => { upload.reset(); onDone('We do not know if the upload arrived. Check the document list before uploading again.', 'warning'); };

  return (
    <Card title={`${a.hmo.name}, from ${a.effective_from}`}>
      <div className="badges"><Badge tone={v?.tone}>{v?.label ?? a.verification_status}</Badge></div>
      {a.hmo.regulator_not_listed ? <Notice tone="warning">{NOT_ON_REGISTER}</Notice> : null}
      <p className="muted">{a.accreditation_reference ? `Reference ${a.accreditation_reference} · ` : ''}{a.effective_until ? `Until ${a.effective_until}` : 'No end date'}</p>
      {a.rejection_reason ? <Notice tone="error">Rejected: {a.rejection_reason}</Notice> : null}
      {a.documents.length > 0 ? (
        <ul className="settings-list">
          {a.documents.map((d) => (
            <li key={d.id}><span>{DOCUMENT_TYPES[d.document_type] ?? d.document_type}</span><Badge tone={SCAN[d.scan_status]?.tone}>{SCAN[d.scan_status]?.label ?? d.scan_status}</Badge></li>
          ))}
        </ul>
      ) : <p className="muted">No documents yet.</p>}
      {a.verification_status === 'PENDING' ? (
        <form className="filters" onSubmit={send} aria-label={`Add a document to ${a.hmo.name}`} noValidate>
          {upload.error && !upload.pending ? <div className="filters__help"><Notice tone="error">{hmoMessage(upload.error)}</Notice></div> : null}
          <SelectField label="Document type" value={type} onChange={(e) => setType(e.target.value)}>
            {Object.entries(DOCUMENT_TYPES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </SelectField>
          <TextField label="File (PDF, JPEG or PNG)" type="file" accept="application/pdf,image/jpeg,image/png" disabled={upload.busy || upload.pending}
            onChange={(e) => setFile(e.target.files?.[0] ?? null)} error={fieldError(upload.error, 'file') ?? (missing && !file ? 'Choose a file.' : undefined)} />
          {upload.pending ? <Button type="button" variant="secondary" onClick={check}>Check the list</Button> : <Button type="submit" variant="secondary" loading={upload.busy}>Upload</Button>}
        </form>
      ) : null}
      {!open ? null : confirming ? (
        <WriteForm write={end} label={`End ${a.hmo.name} accreditation`} submitLabel="End accreditation" danger
          onCancel={(unknown) => { setConfirming(false); if (unknown) reload(); }}
          onSubmit={() => void end.send(`end:${a.id}`, null, async () => unwrap(await api.DELETE('/clinics/{clinicId}/locations/{locationId}/hmo-accreditations/{id}', { params: { path: { ...path, id: a.id } } })),
            { onDone: () => onDone('The accreditation was ended.'), onRefused: reload })}>
          <p>Patients will no longer see this location as accredited by {a.hmo.name}. To restore it you submit it again.</p>
        </WriteForm>
      ) : (
        <div><Button variant="ghost" onClick={() => setConfirming(true)} aria-label={`End accreditation: ${a.hmo.name} from ${a.effective_from}`}>End accreditation</Button></div>
      )}
    </Card>
  );
}
