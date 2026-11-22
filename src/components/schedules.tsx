'use client';

import { useState, type FormEvent } from 'react';
import { Badge, Button, Card, Notice, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, fieldError, formatDateTime, prepareWrites, unwrap, userMessage } from '@/lib/api';
import { DAYS, type ClinicDetail } from '@/lib/clinics';
import { useLoad } from '@/lib/useLoad';
import type { components } from '@mediconnect/api-client';

type Schedule = components['schemas']['ScheduleResource'];
type ScheduleException = components['schemas']['ScheduleExceptionResource'];
type ExceptionType = components['schemas']['CreateScheduleExceptionRequest']['exception_type'];

/** What a clinic records for one of its doctors at one location. Clinic-wide closures are holidays (above). */
const CLINIC_TYPES: { value: ExceptionType; label: string }[] = [
  { value: 'TEMPORARY_UNAVAILABILITY', label: 'Doctor unavailable here' },
  { value: 'CLINIC_REQUESTED_CHANGE', label: 'Clinic schedule change' },
  { value: 'CLINIC_CLOSURE', label: 'Room or wing closed' },
];

const LABELS: Record<string, string> = {
  VACATION: 'Vacation', SICK_LEAVE: 'Sick leave', EMERGENCY_LEAVE: 'Emergency leave', TEMPORARY_UNAVAILABILITY: 'Unavailable', SPECIAL_HOURS: 'Extra hours',
  CLINIC_CLOSURE: 'Closed', PUBLIC_HOLIDAY: 'Public holiday', DOCTOR_REQUESTED_CHANGE: 'Doctor schedule change', CLINIC_REQUESTED_CHANGE: 'Clinic schedule change',
};

/** "9:00 AM" from "09:00". */
function time(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * Doctor schedules and time off at this clinic (increment 4.9): managers see
 * each doctor's weekly hours here and record unavailability at a location.
 * Booked appointments in a blocked time are kept and flagged for
 * rescheduling, never cancelled. Doctors edit their own weekly hours in the app.
 */
export function DoctorSchedules({ clinic }: { clinic: ClinicDetail }) {
  const schedules = useLoad(async () => unwrap(await api.GET('/schedules', { params: { query: { clinic_id: clinic.id } } })) as Schedule[], [clinic.id]);
  const exceptions = useLoad(async () => unwrap(await api.GET('/schedule-exceptions', { params: { query: { clinic_id: clinic.id } } })) as ScheduleException[], [clinic.id]);
  const doctors = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/doctor-assignments', { params: { path: { clinicId: clinic.id } } })), [clinic.id]);
  const modes = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/service-modes', { params: { path: { clinicId: clinic.id } } })), [clinic.id]);

  const practising = (doctors.data ?? []).filter((a) => a.status === 'ACTIVE');
  const [doctorId, setDoctorId] = useState('');
  const [locationId, setLocationId] = useState(clinic.locations[0]?.id ?? '');
  const [type, setType] = useState<ExceptionType>('TEMPORARY_UNAVAILABILITY');
  const [starts, setStarts] = useState('');
  const [ends, setEnds] = useState('');
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const chosenDoctor = doctorId || practising[0]?.doctor_profile_id || '';
  const name = (id: string) => practising.find((a) => a.doctor_profile_id === id)?.doctor_display_name ?? (doctors.data ?? []).find((a) => a.doctor_profile_id === id)?.doctor_display_name ?? 'Doctor';
  const place = (id: string | null) => clinic.locations.find((l) => l.id === id)?.name ?? 'All locations';
  const service = (modeId: string) => (modes.data ?? []).find((m) => m.service_mode_id === modeId)?.service_name ?? 'Service';

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setBusy('add');
    setError(null);
    setMessage(null);
    try {
      await prepareWrites();
      // datetime-local values are Manila wall time: send them with the +08:00 offset.
      const result = unwrap(await api.POST('/schedule-exceptions', { body: { doctor_profile_id: chosenDoctor, clinic_location_id: locationId, exception_type: type, starts_at: `${starts}:00+08:00`, ends_at: `${ends}:00+08:00`, reason: reason.trim() || null } })) as ScheduleException & { affected_appointments: string[] };
      const n = result.affected_appointments.length;
      setMessage(`Saved for ${name(chosenDoctor)}.${n > 0 ? ` ${n} booked ${n === 1 ? 'appointment falls' : 'appointments fall'} in this time: kept and marked for rescheduling, not cancelled. Contact the ${n === 1 ? 'patient' : 'patients'} to rebook.` : ' No booked appointments are affected.'}`);
      setReason('');
      exceptions.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (e: ScheduleException) => {
    setBusy(e.id);
    setError(null);
    try {
      await prepareWrites();
      unwrap(await api.DELETE('/schedule-exceptions/{exceptionId}', { params: { path: { exceptionId: e.id } } }));
      setMessage(`Removed. ${name(e.doctor_profile_id)}'s weekly schedule applies again for those dates.`);
      exceptions.reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  };

  const formError = error && !fieldError(error, 'starts_at') && !fieldError(error, 'ends_at') ? error : null;

  return (
    <Card title="Doctor schedules">
      <p className="muted">Doctors set their weekly hours in the MediConnect app. Patients only see open times inside this clinic&apos;s opening hours.</p>
      {message ? <Notice tone="success">{message}</Notice> : null}
      {formError ? <Notice tone="error">{userMessage(formError)}</Notice> : null}

      <h3 className="subheading">Weekly hours</h3>
      {schedules.loading && !schedules.data ? <StateMessage state="loading" message="Loading schedules" /> : null}
      {schedules.error ? <StateMessage state="error" message={userMessage(schedules.error)} onRetry={schedules.reload} /> : null}
      {schedules.data && schedules.data.length === 0 ? <p className="muted">No doctor has set hours at this clinic yet.</p> : null}
      {schedules.data && schedules.data.length > 0 ? (
        <ul className="settings-list">
          {schedules.data.map((s) => (
            <li key={s.id}>
              <span>
                <strong>{name(s.doctor_profile_id)}</strong> · {s.name} {s.status === 'DRAFT' ? <Badge tone="info">Draft</Badge> : <Badge tone="success">Active</Badge>}
                <span className="muted small"> · from {s.effective_from ?? 'now'}{s.effective_until ? ` to ${s.effective_until}` : ''}</span>
              </span>
              <ul className="plain-list small">
                {[...s.shifts].sort((a, b) => a.day_of_week - b.day_of_week || a.starts_at.localeCompare(b.starts_at)).map((sh) => (
                  <li key={sh.id}>
                    {DAYS[sh.day_of_week - 1]} {time(sh.starts_at)} to {time(sh.ends_at)} · {place(sh.clinic_location_id)} · {service(sh.doctor_service_mode_id)} · {sh.slot_duration_minutes}-minute slots
                    {sh.max_appointments ? `, up to ${sh.max_appointments}` : ''}
                    {sh.breaks.map((b) => `, break ${time(b.starts_at)} to ${time(b.ends_at)}`).join('')}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}

      <h3 className="subheading">Time off and changes</h3>
      {exceptions.error ? <StateMessage state="error" message={userMessage(exceptions.error)} onRetry={exceptions.reload} /> : null}
      {exceptions.data && exceptions.data.length === 0 ? <p className="muted">Nothing planned.</p> : null}
      {exceptions.data && exceptions.data.length > 0 ? (
        <ul className="settings-list">
          {exceptions.data.map((e) => (
            <li key={e.id} className="assignment">
              <span>
                <strong>{name(e.doctor_profile_id)}</strong> · {LABELS[e.exception_type] ?? 'Schedule change'}
                <span className="muted small"> · {formatDateTime(e.starts_at)} to {formatDateTime(e.ends_at)} · {place(e.clinic_location_id)}</span>
              </span>
              {CLINIC_TYPES.some((t) => t.value === e.exception_type) ? (
                <Button variant="ghost" loading={busy === e.id} onClick={() => void remove(e)}>Remove</Button>
              ) : <span className="muted small">Set by the doctor</span>}
            </li>
          ))}
        </ul>
      ) : null}

      {practising.length === 0 ? <p className="muted">Once a doctor practises here, you can record their time off at this clinic.</p> : (
        <form className="filters" onSubmit={(e) => void add(e)}>
          <SelectField label="Doctor" value={chosenDoctor} onChange={(e) => setDoctorId(e.target.value)}>
            {practising.map((a) => <option key={a.id} value={a.doctor_profile_id}>{a.doctor_display_name}</option>)}
          </SelectField>
          <SelectField label="Location" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {clinic.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SelectField>
          <SelectField label="What" value={type} onChange={(e) => setType(e.target.value as ExceptionType)}>
            {CLINIC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </SelectField>
          <TextField label="From (Philippine time)" type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} error={fieldError(error, 'starts_at')} required />
          <TextField label="To (Philippine time)" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} error={fieldError(error, 'ends_at')} required />
          <TextField label="Note (optional)" value={reason} onChange={(e) => setReason(e.target.value)} hint="Seen by the doctor and clinic staff." />
          <div className="filters__help"><Notice tone="warning">Booked appointments in this time are not cancelled. They are marked for rescheduling so the clinic can contact the patients.</Notice></div>
          <Button type="submit" variant="secondary" loading={busy === 'add'}>Save</Button>
        </form>
      )}
    </Card>
  );
}
