'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Badge, Button, PageHeader, SelectField, StateMessage, TextField } from '@/components/ui';
import { useNow, useWaiting } from '@/components/waiting';
import { AnswerBy, WaitingBookings } from '@/components/WaitingBookings';
import { api, formatDateTime, unwrap, userMessage } from '@/lib/api';
import { expiryText, paidOnlineText } from '@/lib/booking-fees';
import { addDays, APPOINTMENT_STATUS, manilaToday, patientName, type Appointment, type AppointmentStatus } from '@/lib/appointments';
import type { ClinicDetail, ClinicSummary } from '@/lib/clinics';
import { useLoad } from '@/lib/useLoad';

type Filters = { clinicId: string; locationId: string; status: AppointmentStatus | ''; from: string; to: string };

// Kept in memory only, so coming back from an appointment keeps the view. Never in the URL or browser storage.
let remembered: Filters | null = null;

/** The appointments at the signed-in staff member's own clinic locations. */
export default function Appointments() {
  const clinics = useLoad(async () => unwrap(await api.GET('/me/clinics')) as ClinicSummary[], []);

  return (
    <>
      <PageHeader title="Appointments" description="Appointments at the clinic locations you work at, soonest first." />
      {clinics.loading && !clinics.data ? <StateMessage state="loading" message="Loading your clinics" /> : null}
      {clinics.error ? <StateMessage state="error" message={userMessage(clinics.error)} onRetry={clinics.reload} /> : null}
      {clinics.data && clinics.data.length === 0 ? <StateMessage state="empty" message="You are not a member of any clinic yet. A clinic manager can invite you." /> : null}
      {clinics.data && clinics.data.length > 0 ? <><WaitingBookings severalClinics={clinics.data.length > 1} /><Queue clinics={clinics.data} /></> : null}
    </>
  );
}

function Queue({ clinics }: { clinics: ClinicSummary[] }) {
  const [filters, setFilters] = useState<Filters>(() => (remembered && clinics.some((c) => c.id === remembered?.clinicId)
    ? remembered
    : { clinicId: clinics[0].id, locationId: '', status: '', from: manilaToday(), to: '' }));
  // Cursors of the pages passed through; the last one is the page shown.
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { clinicId, locationId, status, from, to } = filters;
  const badRange = Boolean(from && to && to < from);

  const change = (patch: Partial<Filters>) => {
    remembered = { ...filters, ...patch };
    setFilters(remembered);
    setCursors([]);
  };

  const locations = useLoad(async () => ({
    clinicId,
    rows: (unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId } } })) as ClinicDetail).locations,
  }), [clinicId]);

  const list = useLoad(async () => {
    if (badRange) return null;
    // Days are Manila days (the launch market has one time zone); `to` is exclusive in the API.
    const result = await api.GET('/appointments', { params: { query: {
      as: 'clinic', clinic_id: clinicId,
      ...(locationId ? { clinic_location_id: locationId } : {}),
      ...(status ? { status } : {}),
      ...(from ? { from: `${from}T00:00:00+08:00` } : {}),
      ...(to ? { to: `${addDays(to, 1)}T00:00:00+08:00` } : {}),
      ...(cursor ? { cursor } : {}),
    } as never } });
    return { rows: unwrap(result) as Appointment[], next: (result.data as { meta?: { next_cursor: string | null } } | undefined)?.meta?.next_cursor ?? null };
  }, [filters, cursor]);

  const rows = list.data?.rows ?? [];
  const ready = !badRange && !list.loading && !list.error && list.data;
  const waiting = useWaiting();
  const now = useNow(rows.some((a) => a.confirm_by), list.data);

  return (
    <>
      <div className="filters">
        {clinics.length > 1 ? (
          <SelectField label="Clinic" value={clinicId} onChange={(e) => change({ clinicId: e.target.value, locationId: '' })}>
            {clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        ) : null}
        <SelectField label="Location" value={locationId} onChange={(e) => change({ locationId: e.target.value })}>
          <option value="">All my locations</option>
          {locations.data?.clinicId === clinicId ? locations.data.rows.map((l) => <option key={l.id} value={l.id}>{l.name}</option>) : null}
        </SelectField>
        <SelectField label="Status" value={status} onChange={(e) => change({ status: e.target.value as Filters['status'] })}>
          <option value="">Any status</option>
          {Object.entries(APPOINTMENT_STATUS).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
        <TextField label="From date" type="date" value={from} onChange={(e) => change({ from: e.target.value })} />
        <TextField label="To date" type="date" value={to} min={from || undefined} error={badRange ? 'Choose a date on or after the From date.' : undefined} onChange={(e) => change({ to: e.target.value })} />
        <Button variant="secondary" onClick={() => { list.reload(); waiting.refresh(); }}>Refresh</Button>
      </div>
      {locations.error ? <p className="muted" role="status">Locations could not be loaded. The list shows all your locations.</p> : null}

      {!badRange && list.loading ? <StateMessage state="loading" message="Loading appointments" /> : null}
      {!badRange && !list.loading && list.error ? <StateMessage state="error" message={userMessage(list.error)} onRetry={list.reload} /> : null}
      {ready && rows.length === 0 ? (
        <StateMessage
          state="empty"
          message={locationId
            ? 'No appointments match these filters. You only see appointments at the locations you are assigned to.'
            : 'No appointments match these filters.'}
        />
      ) : null}
      {ready && rows.length > 0 ? (
        <div className="table-wrap" role="region" aria-label="Appointments table" tabIndex={0}>
          <table className="table">
            <thead><tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Status</th><th scope="col">Doctor</th><th scope="col">Location</th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td><Link href={`/appointments/${a.id}`} className="nowrap">{formatDateTime(a.starts_at, a.timezone)}</Link></td>
                  <td>{patientName(a)} <span className="muted nowrap">{a.reference_code}</span></td>
                  <td>
                    <div className="badges">
                      <Badge tone={APPOINTMENT_STATUS[a.status].tone}>{APPOINTMENT_STATUS[a.status].label}</Badge>
                      {a.needs_rescheduling ? <Badge tone="warning">Needs a new time</Badge> : null}
                    </div>
                    {a.confirm_by ? <div className="muted small"><AnswerBy appointment={a} now={now} /></div> : null}
                    {paidOnlineText(a) ? <div className="muted small">{paidOnlineText(a)}</div> : null}
                    {expiryText(a) ? <div className="muted small">{expiryText(a)}</div> : null}
                  </td>
                  <td>{a.doctor.display_name} <span className="muted">· {a.service.name}</span></td>
                  <td>{a.location?.name ?? 'Online'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {ready && (cursors.length > 0 || list.data?.next) ? (
        <nav className="pagination" aria-label="Pagination">
          <span className="muted">Page {cursors.length + 1}</span>
          <div className="pagination__buttons">
            <Button variant="secondary" disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</Button>
            <Button variant="secondary" disabled={!list.data?.next} onClick={() => setCursors([...cursors, list.data!.next!])}>Next</Button>
          </div>
        </nav>
      ) : null}
    </>
  );
}
