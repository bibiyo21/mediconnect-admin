'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { WaitingInvitations } from '@/components/clinic-invitations';
import { ActionDialog } from '@/components/payouts';
import { DoctorSchedules } from '@/components/schedules';
import { Badge, Button, Card, Notice, PageHeader, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, fieldError, formatDateTime, prepareWrites, unwrap, userMessage } from '@/lib/api';
import { DAYS, hoursSummary, type ClinicDetail, type ClinicLocation } from '@/lib/clinics';
import { outcomeUnknown } from '@/lib/refunds';
import { hasRole, useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

type Hour = { day_of_week: number; opens_at: string; closes_at: string };

export default function ClinicPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId: id } } })) as ClinicDetail, [id]);
  const [clinic, setClinic] = useState<ClinicDetail | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { account } = useSession();
  const shown = clinic ?? data;

  if (loading && !data) return <StateMessage state="loading" message="Loading clinic" />;
  if (error || !shown) return <StateMessage state="error" message={userMessage(error)} onRetry={reload} />;

  const done = (updated: ClinicDetail, message: string) => {
    setClinic(updated);
    setNotice(message);
  };
  const can = shown.abilities;
  const mayInvite = can.manage_staff || inviteLocations(shown, account?.id).length > 0;
  // A failed read keeps what is on screen.
  const reread = async () => {
    try {
      setClinic(unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId: id } } })) as ClinicDetail);
    } catch {
      // Nothing to say: the page keeps the last answer.
    }
  };

  return (
    <>
      <p><Link href="/clinics">← All clinics</Link></p>
      <PageHeader title={shown.name} description={`${shown.organization.name} · ${shown.organization.organization_type.replace('_', ' ').toLowerCase()}`} actions={shown.status === 'ACTIVE' ? <Badge tone="success">Active</Badge> : <Badge>Inactive</Badge>} />
      {notice ? <Notice tone="success">{notice}</Notice> : null}
      {!can.update && !can.manage_hours && !mayInvite && !can.manage_doctors ? <Notice>You can view this clinic. Changes are made by its managers.</Notice> : null}

      <ClinicDetails clinic={shown} onDone={done} />
      {/* hmos.manage_accreditation: managers of this clinic and platform admins. */}
      {hasRole(account, 'CLINIC_MANAGER', 'ADMIN', 'SUPER_ADMIN') ? <p><Link href={`/clinics/${shown.id}/accreditations`}>HMO accreditation and doctor acceptance</Link></p> : null}
      {/* clinics.manage_booking_policy: this clinic's managers only. */}
      {hasRole(account, 'CLINIC_MANAGER') ? <p><Link href={`/clinics/${shown.id}/booking-settings`}>Booking settings</Link></p> : null}
      {shown.locations.length === 0 ? <StateMessage state="empty" message="This clinic has no locations yet." /> : null}
      {shown.locations.map((l) => <LocationCard key={l.id} clinic={shown} location={l} onDone={done} />)}
      {can.update ? <NewLocation clinicId={shown.id} onDone={done} /> : null}
      <Holidays clinic={shown} onDone={done} />
      <Staff clinic={shown} onDone={done} onRead={setClinic} onReread={reread} />
      {can.manage_doctors ? <Doctors clinic={shown} /> : null}
      {can.manage_doctors ? <DoctorSchedules clinic={shown} /> : null}
    </>
  );
}

type Done = (clinic: ClinicDetail, message: string) => void;

function useAction() {
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await prepareWrites();
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return { error, busy, run, clear: () => setError(null) };
}

function ClinicDetails({ clinic, onDone }: { clinic: ClinicDetail; onDone: Done }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(clinic.name);
  const [description, setDescription] = useState(clinic.description ?? '');
  const { error, busy, run } = useAction();

  const save = (event: FormEvent) => {
    event.preventDefault();
    void run('save', async () => {
      const updated = unwrap(await api.PATCH('/clinics/{clinicId}', { params: { path: { clinicId: clinic.id } }, body: { name: name.trim(), description: description.trim() || null } })) as ClinicDetail;
      setEditing(false);
      onDone(updated, 'Clinic details saved.');
    });
  };

  return (
    <Card title="Clinic details">
      {editing ? (
        <form className="stack" onSubmit={save}>
          {error && !fieldError(error, 'name') ? <Notice tone="error">{userMessage(error)}</Notice> : null}
          <TextField label="Clinic name" value={name} onChange={(e) => setName(e.target.value)} error={fieldError(error, 'name')} required />
          <TextField label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
          <div className="row-actions">
            <Button type="submit" loading={busy === 'save'}>Save</Button>
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          <p>{clinic.description ?? <span className="muted">No description.</span>}</p>
          {clinic.abilities.update ? <div><Button variant="secondary" onClick={() => setEditing(true)}>Edit clinic details</Button></div> : null}
        </>
      )}
    </Card>
  );
}

function LocationCard({ clinic, location, onDone }: { clinic: ClinicDetail; location: ClinicLocation; onDone: Done }) {
  const [editingHours, setEditingHours] = useState(false);
  const [hours, setHours] = useState<Hour[]>(location.operating_hours);
  const [service, setService] = useState({ name: '', minutes: '' });
  const { error, busy, run } = useAction();

  const saveHours = (event: FormEvent) => {
    event.preventDefault();
    void run('hours', async () => {
      const updated = unwrap(await api.PUT('/clinics/{clinicId}/locations/{locationId}/operating-hours', { params: { path: { clinicId: clinic.id, locationId: location.id } }, body: { hours } })) as ClinicDetail;
      setEditingHours(false);
      onDone(updated, `Hours saved for ${location.name}.`);
    });
  };

  const addService = (event: FormEvent) => {
    event.preventDefault();
    void run('service', async () => {
      const updated = unwrap(await api.POST('/clinics/{clinicId}/locations/{locationId}/services', {
        params: { path: { clinicId: clinic.id, locationId: location.id } },
        body: { name: service.name.trim(), default_duration_minutes: service.minutes ? Number(service.minutes) : null },
      })) as ClinicDetail;
      setService({ name: '', minutes: '' });
      onDone(updated, `Added ${service.name.trim()}.`);
    });
  };

  const address = [location.address_line1, location.address_line2, location.barangay, location.city, location.province, location.postal_code].filter(Boolean).join(', ');
  return (
    <section className="card" aria-labelledby={`loc-${location.id}`}>
      <div className="page-header">
        <div>
          <h2 id={`loc-${location.id}`} className="card__title">{location.name}</h2>
          <p className="muted small">{address}{location.hospital_name ? ` · ${location.hospital_name}` : ''}</p>
        </div>
        {location.status === 'ACTIVE' ? null : <Badge>Inactive</Badge>}
      </div>
      {error ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      <dl className="details">
        <dt>Phone</dt><dd>{location.phone ?? '—'}</dd>
        <dt>Time zone</dt><dd>{location.timezone}</dd>
        <dt>Hours</dt><dd>{hoursSummary(location.operating_hours)}</dd>
      </dl>

      {editingHours ? (
        <form className="stack" onSubmit={saveHours}>
          <fieldset className="hours">
            <legend>Weekly hours for {location.name}</legend>
            {hours.length === 0 ? <p className="muted">No hours: the location shows as closed every day.</p> : null}
            {hours.map((h, i) => (
              <div className="hours__row" key={i}>
                <SelectField label="Day" value={String(h.day_of_week)} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, day_of_week: Number(e.target.value) } : x)))}>
                  {DAYS.map((d, k) => <option key={d} value={k + 1}>{d}</option>)}
                </SelectField>
                <TextField label="Opens" type="time" value={h.opens_at} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, opens_at: e.target.value } : x)))} error={fieldError(error, `hours.${i}.opens_at`)} required />
                <TextField label="Closes" type="time" value={h.closes_at} onChange={(e) => setHours(hours.map((x, j) => (j === i ? { ...x, closes_at: e.target.value } : x)))} error={fieldError(error, `hours.${i}.closes_at`)} required />
                <Button type="button" variant="ghost" onClick={() => setHours(hours.filter((_, j) => j !== i))} aria-label={`Remove ${DAYS[h.day_of_week - 1]} ${h.opens_at} to ${h.closes_at}`}>Remove</Button>
              </div>
            ))}
          </fieldset>
          <div className="row-actions">
            <Button type="button" variant="secondary" onClick={() => setHours([...hours, { day_of_week: 1, opens_at: '08:00', closes_at: '17:00' }])}>Add hours</Button>
            <Button type="submit" loading={busy === 'hours'}>Save hours</Button>
            <Button type="button" variant="ghost" onClick={() => { setHours(location.operating_hours); setEditingHours(false); }}>Cancel</Button>
          </div>
        </form>
      ) : clinic.abilities.manage_hours ? (
        <div><Button variant="secondary" onClick={() => setEditingHours(true)} aria-label={`Edit hours for ${location.name}`}>Edit hours</Button></div>
      ) : null}

      <details>
        <summary>Services ({location.services.length})</summary>
        <ul className="settings-list">
          {location.services.map((s) => (
            <li key={s.id}><span>{s.name}{s.default_duration_minutes ? <span className="muted"> · {s.default_duration_minutes} min</span> : null}</span>{s.status === 'ACTIVE' ? null : <Badge>Inactive</Badge>}</li>
          ))}
        </ul>
        {clinic.abilities.update ? (
          <form className="filters" onSubmit={addService}>
            <TextField label={`New service at ${location.name}`} value={service.name} onChange={(e) => setService({ ...service, name: e.target.value })} error={fieldError(error, 'name')} required />
            <TextField label="Usual length (minutes)" type="number" min={5} max={480} value={service.minutes} onChange={(e) => setService({ ...service, minutes: e.target.value })} />
            <Button type="submit" variant="secondary" loading={busy === 'service'}>Add service</Button>
          </form>
        ) : null}
      </details>
    </section>
  );
}

function NewLocation({ clinicId, onDone }: { clinicId: string; onDone: Done }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: '', address: '', city: '', phone: '' });
  const { error, busy, run } = useAction();
  if (!open) return <div><Button variant="secondary" onClick={() => setOpen(true)}>Add a location</Button></div>;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run('loc', async () => {
      const updated = unwrap(await api.POST('/clinics/{clinicId}/locations', { params: { path: { clinicId } }, body: { name: form.name.trim(), address_line1: form.address.trim(), city: form.city.trim(), phone: form.phone.trim() || null } })) as ClinicDetail;
      setOpen(false);
      setForm({ name: '', address: '', city: '', phone: '' });
      onDone(updated, `Added location ${form.name.trim()}.`);
    });
  };

  return (
    <Card title="Add a location">
      <form className="filters" onSubmit={submit}>
        <TextField label="Location name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} error={fieldError(error, 'name')} required />
        <TextField label="Street address" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} error={fieldError(error, 'address_line1')} required />
        <TextField label="City" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} error={fieldError(error, 'city')} required />
        <TextField label="Phone (optional)" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} error={fieldError(error, 'phone')} />
        <Button type="submit" loading={busy === 'loc'}>Add location</Button>
      </form>
    </Card>
  );
}

function Holidays({ clinic, onDone }: { clinic: ClinicDetail; onDone: Done }) {
  const [form, setForm] = useState({ date: '', name: '', closed: 'true', opens: '08:00', closes: '12:00' });
  const { error, busy, run } = useAction();

  const add = (event: FormEvent) => {
    event.preventDefault();
    void run('add', async () => {
      const closed = form.closed === 'true';
      const updated = unwrap(await api.POST('/clinics/{clinicId}/holidays', { params: { path: { clinicId: clinic.id } }, body: {
        date: form.date, name: form.name.trim(), is_closed: closed, ...(closed ? {} : { special_opens_at: form.opens, special_closes_at: form.closes }),
      } as never })) as ClinicDetail;
      setForm({ ...form, date: '', name: '' });
      onDone(updated, `Added ${form.name.trim()}.`);
    });
  };
  const remove = (holidayId: string, name: string) => void run(holidayId, async () => {
    onDone(unwrap(await api.DELETE('/clinics/{clinicId}/holidays/{holidayId}', { params: { path: { clinicId: clinic.id, holidayId } } })) as ClinicDetail, `Removed ${name}.`);
  });

  return (
    <Card title="Closures and special hours">
      {error ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      {clinic.holidays.length === 0 ? <p className="muted">No closures planned.</p> : (
        <ul className="settings-list">
          {clinic.holidays.map((h) => (
            <li key={h.id}>
              <span>{h.date} · {h.name} · {h.is_closed ? 'Closed' : `Open ${h.special_opens_at}–${h.special_closes_at}`}</span>
              {clinic.abilities.manage_hours ? <Button variant="ghost" loading={busy === h.id} onClick={() => remove(h.id, h.name)} aria-label={`Remove ${h.name} on ${h.date}`}>Remove</Button> : null}
            </li>
          ))}
        </ul>
      )}
      {clinic.abilities.manage_hours ? (
        <form className="filters" onSubmit={add}>
          <TextField label="Date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} error={fieldError(error, 'date')} required />
          <TextField label="Name" placeholder="Christmas Day" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          <SelectField label="Hours that day" value={form.closed} onChange={(e) => setForm({ ...form, closed: e.target.value })}>
            <option value="true">Closed all day</option>
            <option value="false">Special hours</option>
          </SelectField>
          {form.closed === 'false' ? (
            <>
              <TextField label="Opens" type="time" value={form.opens} onChange={(e) => setForm({ ...form, opens: e.target.value })} />
              <TextField label="Closes" type="time" value={form.closes} onChange={(e) => setForm({ ...form, closes: e.target.value })} error={fieldError(error, 'special_closes_at')} />
            </>
          ) : null}
          <Button type="submit" variant="secondary" loading={busy === 'add'}>Add</Button>
        </form>
      ) : null}
    </Card>
  );
}

/**
 * Where this person may invite staff. `abilities` speaks for the whole clinic only; a manager of some locations is named, with each of them, in their
 * own rows of the member list (membership is the access, D-17). The server checks every invitation again.
 */
function inviteLocations(clinic: ClinicDetail, accountId: string | undefined): ClinicLocation[] {
  if (clinic.abilities.manage_staff) return clinic.locations;
  return clinic.locations.filter((l) => clinic.members.some((m) => m.user_id === accountId && m.member_role === 'CLINIC_MANAGER' && m.clinic_location_id === l.id));
}

/** Adding someone only invites them: they join when they accept (HAG-125). */
function Staff({ clinic, onDone, onRead, onReread }: { clinic: ClinicDetail; onDone: Done; onRead: (clinic: ClinicDetail) => void; onReread: () => void }) {
  const [by, setBy] = useState<'email' | 'mobile'>('email');
  const [email, setEmail] = useState('');
  const [mobile, setMobile] = useState('');
  const [role, setRole] = useState('CLINIC_STAFF');
  const [locationId, setLocationId] = useState('');
  const { error, busy, run, clear } = useAction();
  const { account } = useSession();
  const wide = clinic.abilities.manage_staff;
  const places = inviteLocations(clinic, account?.id);
  // Without "Every location", the first of their own stands until another is chosen.
  const place = wide || places.some((l) => l.id === locationId) ? locationId : (places[0]?.id ?? '');
  // The fields that are on screen, so a refusal of one of them is said there and not at the top.
  const fields = [by, 'member_role', 'clinic_location_id'];
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [error]);
  // The pressed Remove goes away with its row: the keyboard stays with the list.
  const list = useRef<HTMLDivElement>(null);
  const [removed, setRemoved] = useState(0);
  useEffect(() => {
    if (removed) list.current?.focus();
  }, [removed]);

  const [target, setTarget] = useState<ClinicDetail['members'][number] | null>(null);
  const [removing, setRemoving] = useState(false);
  const removingRef = useRef(false); // a second press lands before the re-render that disables the button
  const [removeFailure, setRemoveFailure] = useState<unknown>(null);
  /** A removal that was refused or got no answer: it stays on the card, and the keyboard goes to it. */
  const [notRemoved, setNotRemoved] = useState<{ tone: 'error' | 'warning'; text: string } | null>(null);
  const notRemovedBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notRemoved) notRemovedBox.current?.focus();
  }, [notRemoved]);

  const [sent, setSent] = useState(0);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);

  const invite = (event: FormEvent) => {
    event.preventDefault();
    setOutcome(null);
    void run('add', async () => {
      try {
        const contact = by === 'email' ? { email: email.trim() } : { mobile: mobile.trim() };
        onRead(unwrap(await api.POST('/clinics/{clinicId}/members', {
          params: { path: { clinicId: clinic.id } },
          // No location is every location.
          body: { ...contact, member_role: role as 'CLINIC_STAFF', ...(place ? { clinic_location_id: place } : {}) },
        })) as ClinicDetail);
        setEmail('');
        setMobile('');
        setOutcome({
          tone: 'success',
          text: by === 'email'
            ? 'Invitation saved. We do not send an email. Ask them to sign in to MediConnect with this address, verified, and open Clinic invitations.'
            : 'Invitation saved. We do not send a text message. Ask them to sign in to MediConnect with an account that has this mobile number, verified, and open Clinic invitations.',
        });
      } catch (e) {
        if (!outcomeUnknown(e)) throw e;
        setOutcome({ tone: 'warning', text: 'We do not know if the invitation was sent. Check the Waiting list before inviting again.' });
      }
      setSent((n) => n + 1);
    });
  };
  const remove = async (member: ClinicDetail['members'][number]) => {
    if (removingRef.current) return;
    removingRef.current = true;
    const label = member.name ?? 'member';
    let asked = false;
    setRemoving(true);
    setRemoveFailure(null);
    try {
      await prepareWrites();
      asked = true;
      onDone(unwrap(await api.DELETE('/clinics/{clinicId}/members/{memberId}', { params: { path: { clinicId: clinic.id, memberId: member.id } } })) as ClinicDetail, `Removed ${label}. Older invitations to this person stop working. To invite them again, withdraw those and send a new one.`);
      setTarget(null);
      setRemoved((n) => n + 1);
    } catch (e) {
      // Nothing was sent: the question stays open and can be answered again.
      if (!asked) return setRemoveFailure(e);
      setTarget(null);
      setNotRemoved(outcomeUnknown(e)
        ? { tone: 'warning', text: `We do not know if ${label} was removed. Check the list below before trying again.` }
        : { tone: 'error', text: `Your request did not remove ${label}. ${userMessage(e)}` });
      // Somebody else was quicker, or access changed: show what the server has now.
      onReread();
    } finally {
      removingRef.current = false;
      setRemoving(false);
    }
  };
  const ask = (member: ClinicDetail['members'][number]) => {
    setRemoveFailure(null);
    setNotRemoved(null);
    setTarget(member);
  };
  const placeOf = (id: string | null) => (id === null ? null : (clinic.locations.find((l) => l.id === id)?.name ?? 'one location'));
  // As the server judges a removal: whole-clinic access for a whole-clinic row, that location for a location's row, never one's own.
  const mayRemove = (m: ClinicDetail['members'][number]) => m.user_id !== account?.id && (wide || places.some((l) => l.id === m.clinic_location_id));

  return (
    <Card title="Staff">
      {error && !fields.some((f) => fieldError(error, f)) ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      <div ref={notRemovedBox} tabIndex={-1} className="outcome">
        {notRemoved ? <Notice tone={notRemoved.tone}>{notRemoved.text}</Notice> : null}
      </div>
      {/* Stays when the last row goes, so the keyboard has somewhere to be. */}
      <div ref={list} tabIndex={-1}>
        {clinic.members.length === 0 ? (
          // The server sends an empty list to those who may not see it.
          <p className="muted">{clinic.abilities.manage_staff ? 'No staff yet.' : 'No staff to show.'}</p>
        ) : (
          <ul className="settings-list" aria-label="Staff members">
            {clinic.members.map((m) => {
              const at = clinic.locations.find((l) => l.id === m.clinic_location_id)?.name;
              return (
                <li key={m.id}>
                  <span>
                    {m.name ?? m.email ?? m.mobile_masked} <Badge tone="info">{m.member_role === 'CLINIC_MANAGER' ? 'Manager' : 'Staff'}</Badge>
                    <span className="muted small"> · {m.clinic_location_id === null ? 'Every location' : (at ?? 'One location')} · since {formatDateTime(m.joined_at)}</span>
                  </span>
                  {mayRemove(m) ? <Button variant="ghost" onClick={() => ask(m)} aria-label={`Remove ${m.name ?? m.email ?? 'member'}${at ? ` at ${at}` : ''}`}>Remove</Button> : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {wide || places.length > 0 ? (
        <>
          {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
          <form className="filters" ref={form} onSubmit={invite}>
            <p className="muted small filters__help">A manager also has to set up two-step sign-in. Front desk staff do not.</p>
            <SelectField label="Invite by" value={by} onChange={(e) => { setBy(e.target.value as 'email' | 'mobile'); clear(); }}>
              <option value="email">Email address</option>
              <option value="mobile">Mobile number</option>
            </SelectField>
            {by === 'email'
              ? <TextField key="email" label="Their email address" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={fieldError(error, 'email')} required />
              : <TextField key="mobile" label="Their mobile number" type="tel" maxLength={20} hint="For example 0917 123 4567" value={mobile} onChange={(e) => setMobile(e.target.value)} error={fieldError(error, 'mobile')} required />}
            <SelectField label="Role" value={role} onChange={(e) => setRole(e.target.value)} error={fieldError(error, 'member_role')}>
              <option value="CLINIC_STAFF">Staff (front desk)</option>
              <option value="CLINIC_MANAGER">Manager</option>
            </SelectField>
            <SelectField label="Where they work" value={place} onChange={(e) => setLocationId(e.target.value)} error={fieldError(error, 'clinic_location_id')}>
              {wide ? <option value="">Every location</option> : null}
              {places.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </SelectField>
            <Button type="submit" variant="secondary" loading={busy === 'add'}>Invite staff member</Button>
          </form>
          <WaitingInvitations clinic={clinic} sent={sent} onGone={onReread} />
        </>
      ) : null}
      <ActionDialog
        open={target !== null} title="Remove this staff member?" submitLabel="Remove" variant="danger" busy={removing} unknown={false}
        failure={removeFailure ? { tone: 'error', text: userMessage(removeFailure) } : null}
        onSubmit={() => { if (target) void remove(target); }} onClose={() => setTarget(null)}
      >
        {target ? (
          <>
            <p>
              <strong>{target.name ?? target.email ?? target.mobile_masked}</strong>
              {target.name && (target.email ?? target.mobile_masked) ? ` (${target.email ?? target.mobile_masked})` : ''}
              , {target.member_role === 'CLINIC_MANAGER' ? 'manager' : 'front desk staff'}, {placeOf(target.clinic_location_id) ?? 'every location'}.
            </p>
            <p>They lose access to {placeOf(target.clinic_location_id) ?? 'the whole clinic'} now. Older invitations to this person stop working.</p>
          </>
        ) : null}
      </ActionDialog>
    </Card>
  );
}

/**
 * Doctors at this clinic (increment 2.10). A verified doctor is invited by
 * PRC licence number and must accept in the app; fees are set by the doctor.
 */
function Doctors({ clinic }: { clinic: ClinicDetail }) {
  const { data, error: loadError, loading, reload } = useLoad(async () => unwrap(await api.GET('/clinics/{clinicId}/doctor-assignments', { params: { path: { clinicId: clinic.id } } })), [clinic.id]);
  const [licence, setLicence] = useState('');
  const [locationId, setLocationId] = useState(clinic.locations[0]?.id ?? '');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const { error, busy, run } = useAction();

  const invite = (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    void run('invite', async () => {
      const a = unwrap(await api.POST('/clinics/{clinicId}/doctors', { params: { path: { clinicId: clinic.id } }, body: { clinic_location_id: locationId, prc_license_number: licence.trim() } }));
      setLicence('');
      setMessage(`Invitation sent to ${a.doctor_display_name}. MediConnect sends them a short notice by email, or by text message if their account has no email. They accept or decline it in the MediConnect app, under Account, Doctor profile, Your clinics.`);
      reload();
    });
  };
  const end = (assignmentId: string, label: string) => void run(assignmentId, async () => {
    unwrap(await api.POST('/clinics/{clinicId}/doctor-assignments/{assignmentId}/end', { params: { path: { clinicId: clinic.id, assignmentId } }, body: { reason: reasons[assignmentId] ?? '' } }));
    setMessage(`${label} no longer practises here. Their services at this location have ended.`);
    reload();
  });

  return (
    <Card title="Doctors">
      <p className="muted small">A doctor joins only when they accept in the MediConnect app. An invitation stays open until they answer or you withdraw it; one they decline leaves this list.</p>
      {message ? <Notice tone="success">{message}</Notice> : null}
      {error && !fieldError(error, 'prc_license_number') && !fieldError(error, 'reason') ? <Notice tone="error">{userMessage(error)}</Notice> : null}
      {loading && !data ? <StateMessage state="loading" message="Loading doctors" /> : null}
      {loadError ? <StateMessage state="error" message={userMessage(loadError)} onRetry={reload} /> : null}
      {data && data.length === 0 ? <p className="muted">No doctors yet. Invite one below.</p> : null}
      {data && data.length > 0 ? (
        <ul className="settings-list">
          {data.map((a) => (
            <li key={a.id} className="assignment">
              <span>
                {a.doctor_display_name} <Badge tone={a.status === 'ACTIVE' ? 'success' : 'info'}>{a.status === 'ACTIVE' ? 'Practising here' : 'Invitation sent'}</Badge>
                <span className="muted small"> · {a.location_name}{a.effective_from ? ` · since ${formatDateTime(a.effective_from)}` : ` · invited ${formatDateTime(a.requested_at)}`}</span>
              </span>
              <span className="inline-form">
                <TextField label={`Reason (${a.doctor_display_name})`} value={reasons[a.id] ?? ''} onChange={(e) => setReasons({ ...reasons, [a.id]: e.target.value })} error={busy === null ? fieldError(error, 'reason') : undefined} />
                <Button variant="ghost" loading={busy === a.id} onClick={() => end(a.id, a.doctor_display_name)}>{a.status === 'ACTIVE' ? 'End assignment' : 'Withdraw invitation'}</Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {clinic.locations.length > 0 ? (
        <form className="filters" onSubmit={invite}>
          <TextField label="Doctor's PRC licence number" inputMode="numeric" value={licence} onChange={(e) => setLicence(e.target.value)} error={fieldError(error, 'prc_license_number')} required />
          <SelectField label="Location" value={locationId} onChange={(e) => setLocationId(e.target.value)}>
            {clinic.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </SelectField>
          <Button type="submit" variant="secondary" loading={busy === 'invite'}>Invite doctor</Button>
        </form>
      ) : <p className="muted">Add a location before inviting doctors.</p>}
    </Card>
  );
}
