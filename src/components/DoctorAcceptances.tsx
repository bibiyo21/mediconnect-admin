'use client';

/** The HMOs a doctor accepts at one location (§12.8). A clinic manager submits in-person rows; MediConnect verifies them. */
import { useState } from 'react';
import { HmoPicker, useHmoWrite, WriteForm, type Outcome } from '@/components/hmo';
import { Badge, Button, Card, Notice, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, fieldError, unwrap } from '@/lib/api';
import { acceptanceBody, EMPTY_ACCEPTANCE, hmoMessage, NOT_ON_REGISTER, VERIFICATION, type Acceptance } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

export function DoctorAcceptances({ clinicId, locationId }: { clinicId: string; locationId: string }) {
  const { data, error, loading, reload } = useLoad(
    async () => unwrap(await api.GET('/clinics/{clinicId}/doctor-assignments', { params: { path: { clinicId } } }))
      .filter((a) => a.status === 'ACTIVE' && a.clinic_location_id === locationId),
    [clinicId, locationId],
  );
  const [chosen, setChosen] = useState('');
  const doctor = data?.find((a) => a.doctor_profile_id === chosen) ?? data?.[0];

  return (
    <section className="stack" aria-labelledby="acceptances-heading">
      <h2 id="acceptances-heading" className="card__title">HMOs accepted by doctors</h2>
      <p className="muted">For in-person visits at this location. Doctors cannot add their own online acceptance yet.</p>
      {loading && !data ? <StateMessage state="loading" message="Loading doctors" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      {!error && data && !doctor ? <StateMessage state="empty" message="No doctor practises at this location yet." /> : null}
      {!error && doctor ? (
        <>
          <div className="filters">
            <SelectField label="Doctor" value={doctor.doctor_profile_id} onChange={(e) => setChosen(e.target.value)}>
              {data?.map((a) => <option key={a.id} value={a.doctor_profile_id}>{a.doctor_display_name}</option>)}
            </SelectField>
          </div>
          <Rows key={doctor.doctor_profile_id} doctorId={doctor.doctor_profile_id} doctorName={doctor.doctor_display_name} locationId={locationId} />
        </>
      ) : null}
    </section>
  );
}

function Rows({ doctorId, doctorName, locationId }: { doctorId: string; doctorName: string; locationId: string }) {
  const { data, error, loading, reload } = useLoad(
    async () => (unwrap(await api.GET('/doctors/{doctorId}/accepted-hmos/records', { params: { path: { doctorId } } })) as Acceptance[])
      .filter((a) => a.clinic_location_id === locationId),
    [doctorId, locationId],
  );
  const write = useHmoWrite();
  const [form, setForm] = useState(EMPTY_ACCEPTANCE);
  const [missing, setMissing] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const plans = useLoad(
    async () => ({ hmoId: form.hmo_id, list: form.hmo_id ? unwrap(await api.GET('/hmos/{id}/plans', { params: { path: { id: form.hmo_id } } })) : [] }),
    [form.hmo_id],
  );
  // useLoad keeps the last answer while the next one loads or fails: only the chosen HMO's plans count.
  const planList = plans.data?.hmoId === form.hmo_id && !plans.loading && !plans.error ? plans.data.list : null;
  const plansFailed = Boolean(form.hmo_id) && !plans.loading && Boolean(plans.error);
  // Without its plans, "All plans" could be submitted by mistake and tell patients more than is true.
  const plansReady = !form.hmo_id || planList !== null;

  const submit = () => {
    // A retry repeats the request already sent, so the plan list no longer matters.
    if (!form.hmo_id || !form.from || (!plansReady && !write.pending)) return setMissing(true);
    setMissing(false);
    setOutcome(null);
    void write.send('accept', acceptanceBody(form, locationId), async (key, body) => unwrap(await api.POST('/doctors/{doctorId}/accepted-hmos', { params: { path: { doctorId }, header: { 'Idempotency-Key': key } }, body })),
      { onDone: () => { setForm(EMPTY_ACCEPTANCE); setOutcome({ tone: 'success', text: 'Submitted. Patients see it after MediConnect verifies it.' }); reload(); }, onRefused: reload });
  };

  return (
    <>
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {loading && !data ? <StateMessage state="loading" message="Loading accepted HMOs" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      {!error && data && data.length === 0 ? <StateMessage state="empty" message={`No HMO submitted for ${doctorName} here.`} /> : null}
      {!error ? data?.map((a) => <Row key={a.id} doctorId={doctorId} item={a} reload={reload} onDone={(text) => { setOutcome({ tone: 'success', text }); reload(); }} />) : null}
      {error ? null : (
        <Card title={`Add an HMO for ${doctorName}`}>
          <WriteForm write={write} label="Add an accepted HMO" submitLabel="Submit acceptance" onSubmit={submit}>
            <HmoPicker label="Accepted HMO" value={form.hmo_id} onChange={(hmo_id) => setForm({ ...form, hmo_id, plan: '' })} error={fieldError(write.error, 'hmo_id') ?? (missing && !form.hmo_id ? 'Choose the accepted HMO.' : undefined)} />
            <div className="filters">
              <SelectField label="Plan" value={form.plan} disabled={!plansReady} onChange={(e) => setForm({ ...form, plan: e.target.value })}>
                <option value="">{plansReady ? 'All plans' : plansFailed ? 'Plans not loaded' : 'Loading plans…'}</option>
                {planList?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SelectField>
              <SelectField label="Letter of authorization (LOA)" value={form.loa} onChange={(e) => setForm({ ...form, loa: e.target.value })}>
                <option value="">Not known</option>
                <option value="yes">Required</option>
                <option value="no">Not required</option>
              </SelectField>
              <TextField label="Accepted from" type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} error={fieldError(write.error, 'effective_from') ?? (missing && !form.from ? 'Enter the date it starts.' : undefined)} required />
              <TextField label="Accepted until (optional)" type="date" value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} error={fieldError(write.error, 'effective_until')} />
            </div>
            {plansFailed ? <StateMessage state="error" message={`The plans of this HMO did not load. ${hmoMessage(plans.error)}`} onRetry={plans.reload} /> : null}
            {missing && !plansReady && !plansFailed ? <p className="field__error" role="alert">Wait for the plans to load, then submit.</p> : null}
            {fieldError(write.error, 'hmo_plan_id') ? <p className="field__error" role="alert">{fieldError(write.error, 'hmo_plan_id')}</p> : null}
            {fieldError(write.error, 'clinic_location_id') ? <p className="field__error" role="alert">{fieldError(write.error, 'clinic_location_id')}</p> : null}
          </WriteForm>
        </Card>
      )}
    </>
  );
}

function Row({ doctorId, item: a, reload, onDone }: { doctorId: string; item: Acceptance; reload: () => void; onDone: (message: string) => void }) {
  const end = useHmoWrite();
  const [confirming, setConfirming] = useState(false);
  const v = VERIFICATION[a.verification_status];
  const open = ['SELF_REPORTED', 'PENDING', 'VERIFIED'].includes(a.verification_status);
  const name = a.plan ? `${a.hmo.name}, ${a.plan.name}` : a.hmo.name;

  return (
    <Card title={`${name}, from ${a.effective_from}`}>
      <div className="badges"><Badge tone={v?.tone}>{v?.label ?? a.verification_status}</Badge></div>
      <p className="muted">{a.effective_until ? `Until ${a.effective_until}` : 'No end date'}{a.loa_required ? ' · LOA required' : ''}</p>
      {a.hmo.regulator_not_listed ? <Notice tone="warning">{NOT_ON_REGISTER}</Notice> : null}
      {a.verification_status === 'REJECTED' && a.review_note ? <Notice tone="error">Rejected: {a.review_note}</Notice> : null}
      {!open ? null : confirming ? (
        <WriteForm write={end} label={`End acceptance of ${name}`} submitLabel="End acceptance" danger
          onCancel={(unknown) => { setConfirming(false); if (unknown) reload(); }}
          onSubmit={() => void end.send(`end:${a.id}`, null, async () => unwrap(await api.DELETE('/doctors/{doctorId}/accepted-hmos/{id}', { params: { path: { doctorId, id: a.id } } })),
            { onDone: () => onDone('The acceptance was ended.'), onRefused: reload })}>
          <p>Patients will no longer see {a.doctor_name} as accepting {name} here. To restore it you submit it again.</p>
        </WriteForm>
      ) : (
        <div><Button variant="ghost" onClick={() => setConfirming(true)} aria-label={`End acceptance of ${name} from ${a.effective_from}`}>End acceptance</Button></div>
      )}
    </Card>
  );
}
