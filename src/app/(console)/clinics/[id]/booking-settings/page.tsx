'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { BookingExample } from '@/components/BookingExample';
import { WriteForm, useHmoWrite } from '@/components/hmo';
import { Badge, Button, Notice, PageHeader, Pagination, Results, SelectField, StateMessage, TextField } from '@/components/ui';
import { api, ApiError, formatDateTime, serverNow, unwrap, userMessage } from '@/lib/api';
import {
  changedGroups, DESK_METHODS, deskRemark, describeSetting, draftFrom, editedGroup, GROUP_KEYS, groupLabel, groupsOf, isExtraCharge, NO_SETTINGS, NO_SHOW, rebaseDraft, rowInForce, shownPolicy, STANDARD_DEADLINE,
  startsLater, toRequest, type Draft, type DraftErrors, type Group, type Policy, type PolicyRequest, type PolicyVersion, type Scope, type Settings, type ShownPolicy,
} from '@/lib/booking-settings';
import { saveRefusal } from '@/lib/booking-example';
import type { ClinicDetail } from '@/lib/clinics';
import { hmoMessage } from '@/lib/hmos';
import { useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

/** A scope as the page names it. */
interface Named {
  scope: Scope;
  name: string;
  timezone: string;
}

const scopeKey = (type: string, id: string) => `${type}:${id}`;

const readHistory = async (clinicId: string, page: number, perPage?: number) => {
  const result = await api.GET('/clinics/{clinicId}/booking-policies/history', { params: { path: { clinicId }, query: { page, per_page: perPage } } });
  return { rows: unwrap(result) as unknown as PolicyVersion[], meta: (result.data as unknown as { meta: { page: number; last_page: number; total: number } }).meta };
};

/** The settings in force. The history is read, page by page, only while a scope with a later start has not shown its row in force. */
async function readPolicies(clinicId: string): Promise<ShownPolicy[]> {
  const policies = unwrap(await api.GET('/clinics/{clinicId}/booking-policies', { params: { path: { clinicId } } })) as unknown as Policy[];
  const now = serverNow();
  let waiting = policies.filter((p) => startsLater(p.effective_from, now));
  const history: PolicyVersion[] = [];
  for (let page = 1; waiting.length; page += 1) {
    const { rows, meta } = await readHistory(clinicId, page, 100);
    history.push(...rows);
    waiting = page < meta.last_page ? waiting.filter((p) => !rowInForce(history, p.scope_type, p.scope_id, now)) : [];
  }
  return policies.map((p) => shownPolicy(p, history, now));
}

export default function BookingSettingsPage() {
  const { id } = useParams<{ id: string }>();
  const { data, error, loading, reload } = useLoad(async () => {
    // The settings first: their answer says whether this person may be here at all.
    const policies = await readPolicies(id);
    const path = { clinicId: id };
    const [clinic, modes, assignments] = await Promise.all([
      api.GET('/clinics/{clinicId}/management', { params: { path } }).then((r) => unwrap(r) as ClinicDetail),
      api.GET('/clinics/{clinicId}/service-modes', { params: { path } }).then((r) => unwrap(r)),
      api.GET('/clinics/{clinicId}/doctor-assignments', { params: { path } }).then((r) => unwrap(r)),
    ]);
    return { policies, clinic, modes, assignments };
  }, [id]);
  const [saves, setSaves] = useState(0);
  /** When the row each scope shows as in force started, for the history. */
  const [inForce, setInForce] = useState<Record<string, string | null>>({});
  const shown = useCallback((key: string, from: string | null) => setInForce((all) => (all[key] === from ? all : { ...all, [key]: from })), []);

  const back = <p><Link href={`/clinics/${id}`}>← Back to the clinic</Link></p>;

  if (loading && !data) return <><PageHeader title="Booking settings" /><StateMessage state="loading" message="Loading booking settings" /></>;
  if (!data) {
    const status = error instanceof ApiError ? error.status : 0;
    return (
      <>
        {back}
        <PageHeader title="Booking settings" />
        {status === 403 ? <StateMessage state="error" message="You do not have access to the booking settings of this clinic. Only its clinic manager can see and change them, for the locations they manage." />
          : status === 404 ? <StateMessage state="error" message="Clinic not found." />
            : <StateMessage state="error" message={userMessage(error)} onRetry={reload} />}
      </>
    );
  }

  const { clinic, policies, modes, assignments } = data;
  const doctor = (profileId: string) => assignments.find((a) => a.doctor_profile_id === profileId)?.doctor_display_name ?? 'Doctor';
  const locations = policies.filter((p) => p.scope_type === 'CLINIC_LOCATION').map((p) => {
    const location = clinic.locations.find((l) => l.id === p.scope_id);
    const name = location?.name ?? 'Location';
    const timezone = location?.timezone ?? 'Asia/Manila';
    return {
      policy: p,
      name,
      timezone,
      active: location?.status !== 'INACTIVE',
      notSetUp: modes.some((m) => m.clinic_location_id === p.scope_id && m.service_mode_id === null),
      services: modes.filter((m) => m.clinic_location_id === p.scope_id && m.service_mode_id !== null).map((m) => ({
        scope: { type: 'SERVICE_MODE', id: m.service_mode_id! } as Scope,
        name: `${doctor(m.doctor_profile_id)} · ${m.service_name}`,
        timezone,
      })),
    };
  });
  const named = new Map<string, Named>(locations.flatMap((l) => [
    [scopeKey('CLINIC_LOCATION', l.policy.scope_id), { scope: { type: 'CLINIC_LOCATION', id: l.policy.scope_id }, name: l.name, timezone: l.timezone }] as const,
    ...l.services.map((s) => [scopeKey('SERVICE_MODE', s.scope.id), { ...s, name: `${s.name} (${l.name})` }] as const),
  ]));
  const nameOf = (v: PolicyVersion): Named => {
    const known = named.get(scopeKey(v.scope_type, v.scope_id));
    if (known) return known;
    const location = locations.find((l) => l.policy.scope_id === v.clinic_location_id);
    return { scope: { type: 'SERVICE_MODE', id: v.scope_id }, name: `A service that is no longer offered (${location?.name ?? 'Location'})`, timezone: location?.timezone ?? 'Asia/Manila' };
  };
  const policyOf = (scope: Scope, locationId: string): ShownPolicy =>
    policies.find((p) => p.scope_type === scope.type && p.scope_id === scope.id)
    ?? { scope_type: scope.type, scope_id: scope.id, clinic_location_id: locationId, version: 0, effective_from: null, settings: NO_SETTINGS };
  const saved = () => setSaves((n) => n + 1);

  return (
    <>
      {back}
      <PageHeader title="Booking settings" description={clinic.name} />
      <Notice>These settings are not used yet. You can prepare them now; bookings and payments stay as they are until MediConnect switches this on.</Notice>
      <p className="muted">
        After that, where nothing is set: no reservation fee, bookings are confirmed automatically, and patients can pay at the clinic or online.
        A clinic cannot change what a patient gets back when the clinic or the doctor cancels.
      </p>
      {locations.map((l) => (
        <section key={l.policy.scope_id} className="card" aria-labelledby={`loc-${l.policy.scope_id}`}>
          <div className="page-header">
            <h2 id={`loc-${l.policy.scope_id}`} className="card__title">{l.name}</h2>
            {l.active ? null : <Badge>Inactive</Badge>}
          </div>
          <ScopeSettings clinicId={id} scope={{ type: 'CLINIC_LOCATION', id: l.policy.scope_id }} title="Whole location" name={l.name} timezone={l.timezone} policy={l.policy} saves={saves} onSaved={saved} onShown={shown} />
          {l.services.length === 0 ? <p className="muted">No doctor’s service here is set up for booking yet, so there is nothing to set per service.</p> : null}
          {l.services.map((s) => (
            <ScopeSettings key={s.scope.id} clinicId={id} scope={s.scope} title={s.name} name={`${s.name} at ${l.name}`} timezone={s.timezone} policy={policyOf(s.scope, l.policy.scope_id)} saves={saves} onSaved={saved} onShown={shown} />
          ))}
          {l.services.length > 0 && l.notSetUp ? <p className="muted">Services that are not set up for booking yet are not listed.</p> : null}
        </section>
      ))}
      <History clinicId={id} saves={saves} nameOf={nameOf} members={clinic.members} inForce={inForce} />
    </>
  );
}

/** A change set up to start later, beside what bookings read until then. */
function Planned({ id, from, now, later, isMode }: { id: string; from: string; now: Settings; later: Settings; isMode: boolean }) {
  return (
    <>
      <Notice>A change is planned. Starts {from}.</Notice>
      <div role="group" aria-labelledby={`now-${id}`}>
        <h4 id={`now-${id}`}>In force now</h4>
        <Summary settings={now} isMode={isMode} />
      </div>
      <div role="group" aria-labelledby={`later-${id}`}>
        <h4 id={`later-${id}`}>Starts {from}</h4>
        <Summary settings={later} isMode={isMode} />
      </div>
    </>
  );
}

function Summary({ settings, isMode }: { settings: Settings; isMode: boolean }) {
  return (
    <dl className="details">
      {GROUP_KEYS.map((g) => (
        <Row key={g} group={g} value={describeSetting(g, settings, isMode)}>
          {g === 'cancellation' ? <CancellationRemarks standard={!isMode && settings.cancellation_rule === null} /> : null}
        </Row>
      ))}
    </dl>
  );
}

const Row = ({ group, value, children }: { group: Group; value: string; children?: ReactNode }) => <><dt>{groupLabel(group)}</dt><dd>{value}{children}</dd></>;

/** What a rule's name does not say. `standard` is a location that leaves the rule unset. */
const CancellationRemarks = ({ standard }: { standard: boolean }) => (
  <>
    {standard ? <p className="muted small">{STANDARD_DEADLINE}</p> : null}
    <p className="muted small">{NO_SHOW}</p>
  </>
);

/** A save the server refused as invalid: its messages name internal fields, so they are reworded. */
const refusedSave = (error: unknown) => (error instanceof ApiError && error.status === 422 && Object.keys(error.errors).length ? saveRefusal(error.errors) : null);

/** The edit in progress: `base` is what the form started from, the version the save names. */
interface Editing {
  base: Policy;
  draft: Draft;
}

/** Saved somewhere else first. `changes` is null until the newly saved settings have been read. */
type Conflict = { changes: { group: Group; was: string; now: string; mine: boolean }[] | null; failed: boolean };

function ScopeSettings({ clinicId, scope, title, name, timezone, policy, saves, onSaved, onShown }: {
  clinicId: string;
  scope: Scope;
  title: string;
  name: string;
  timezone: string;
  policy: ShownPolicy;
  onShown: (key: string, from: string | null) => void;
  /** Goes up with every save on the page: a location's settings reach its services. */
  saves: number;
  onSaved: () => void;
}) {
  const write = useHmoWrite();
  const isMode = scope.type === 'SERVICE_MODE';
  const [current, setCurrent] = useState<ShownPolicy>(policy);
  useEffect(() => onShown(scopeKey(scope.type, scope.id), current.effective_from), [onShown, scope.type, scope.id, current.effective_from]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const block = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLDivElement>(null);
  const conflictBox = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  /** Goes up when the form closes, so a read that was asked for before then cannot open it again. */
  const closed = useRef(0);

  // The keyboard goes back to "Edit" when the form it was in closes, or to this location or service where there is none.
  useEffect(() => {
    if (!editing && wasEditing.current) (editButton.current?.querySelector('button') ?? block.current)?.focus();
    wasEditing.current = editing !== null;
  }, [editing]);

  // After a 409 the pressed button is disabled or gone: the keyboard goes to what happened, unless the person has moved on.
  useEffect(() => {
    const active = document.activeElement;
    if (conflict && (!active || active === document.body || active.matches(':disabled'))) conflictBox.current?.focus();
  }, [conflict]);

  // To the first field with a problem.
  useEffect(() => {
    block.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [errors, write.error]);

  const read = async (): Promise<ShownPolicy> =>
    (await readPolicies(clinicId)).find((p) => p.scope_type === scope.type && p.scope_id === scope.id) ?? { ...policy, version: 0, effective_from: null, settings: NO_SETTINGS };

  const close = () => {
    closed.current += 1;
    setEditing(null);
    setErrors({});
    setConflict(null);
    write.reset();
  };

  /** After a 409: read what is saved now, keep the person's changes over it, and say what differs. */
  const compare = async (from: Editing) => {
    setConflict({ changes: null, failed: false });
    const turn = closed.current;
    try {
      const latest = await read();
      // The history then names who saved the other change.
      onSaved();
      if (turn !== closed.current) return setCurrent(latest);
      if (latest.planned || isExtraCharge(latest.settings)) {
        setCurrent(latest);
        close();
        return setNotice({ tone: 'warning', text: 'These settings were saved somewhere else while you were editing, so your changes were not saved.' });
      }
      const changes = changedGroups(from.base.settings, latest.settings).map((group) => ({
        group,
        was: describeSetting(group, from.base.settings, isMode),
        now: describeSetting(group, latest.settings, isMode),
        mine: editedGroup(from.base.settings, from.draft, group),
      }));
      setCurrent(latest);
      setEditing({ base: latest, draft: rebaseDraft(from.base.settings, from.draft, latest.settings) });
      setConflict({ changes, failed: false });
    } catch {
      if (turn === closed.current) setConflict({ changes: null, failed: true });
    }
  };

  /** A sent save with no answer, closed by the person: show what the server has. */
  const check = async () => {
    setNotice({ tone: 'warning', text: 'Reading what is saved…' });
    try {
      setCurrent(await read());
      setNotice({ tone: 'warning', text: 'These are the settings saved now. Check them before changing anything.' });
      onSaved();
    } catch {
      setNotice({ tone: 'error', text: 'We could not read the saved settings. Reload the page to see them.' });
    }
  };

  const submit = () => {
    if (!editing) return;
    setNotice(null);
    // While an answer is missing, the same request is sent again (useGuardedWrite holds it).
    const { body, errors: found } = toRequest(editing.draft, scope, editing.base.version);
    if (!body) return setErrors(found ?? {});
    setErrors({});
    void write.send('save', body, async (key, b: PolicyRequest) =>
      unwrap(await api.PUT('/clinics/{clinicId}/booking-policies', { params: { path: { clinicId }, header: { 'Idempotency-Key': key } }, body: b })) as unknown as Policy, {
      onDone: (result) => {
        setCurrent(result);
        close();
        setNotice({ tone: 'success', text: result.version === editing.base.version ? 'Nothing was different, so nothing new was saved.' : 'Settings saved.' });
        onSaved();
      },
      onRefused: (error) => {
        if (error instanceof ApiError && error.code === 'CONCURRENT_MODIFICATION') {
          write.reset();
          void compare(editing);
        } else if (error instanceof ApiError && error.status === 404) {
          setNotice({ tone: 'error', text: 'This location or service is no longer part of the clinic. Reload the page.' });
        }
      },
    });
  };

  /** Drop the person's changes after a conflict; the pressed button goes away, so the keyboard moves to the first field. */
  const discard = () => {
    setEditing({ base: current, draft: draftFrom(current.settings) });
    setErrors({});
    setConflict(null);
    block.current?.querySelector('select')?.focus();
  };

  const set = (change: Partial<Draft>) => setEditing((e) => (e ? { ...e, draft: { ...e.draft, ...change } } : e));
  const headingId = `scope-${scope.id}`;

  // The form is rebuilt from what is read after a 409, so anything typed meanwhile would be lost.
  const reading = conflict !== null && conflict.changes === null && !conflict.failed;

  return (
    <div className="doc" role="group" aria-labelledby={headingId} ref={block} tabIndex={-1}>
      <div className="doc__head">
        <h3 id={headingId} className="doc__title">{title}</h3>
        <span className="muted small">
          {current.version === 0 ? 'Never saved' : current.effective_from ? `Last saved ${formatDateTime(current.effective_from, timezone)}` : current.planned ? 'Nothing saved is in force yet' : ''}
        </span>
      </div>
      {notice ? <Notice tone={notice.tone}>{notice.text}</Notice> : null}
      {editing ? (
        <>
          {conflict ? (
            <div ref={conflictBox} role="group" aria-label="Saved somewhere else" tabIndex={-1}>
              <ConflictNotice conflict={conflict} onRetry={() => void compare(editing)} onDiscard={discard} />
            </div>
          ) : null}
          <WriteForm write={write} label={`Booking settings for ${name}`} submitLabel="Save settings" locked={reading} onSubmit={submit}
            describe={(error) => refusedSave(error)?.message ?? hmoMessage(error)}
            onCancel={(unknown) => { close(); if (unknown) void check(); }}>
            <Fields draft={editing.draft} set={set} isMode={isMode} saved={editing.base.settings}
              error={(field) => errors[field] ?? refusedSave(write.error)?.form[field]} />
          </WriteForm>
        </>
      ) : (
        <>
          {current.planned ? (
            <Planned id={scope.id} from={formatDateTime(current.planned.from, timezone)} now={current.settings} later={current.planned.settings} isMode={isMode} />
          ) : <Summary settings={current.settings} isMode={isMode} />}
          {current.planned ? (
            <p className="muted small">These settings cannot be edited here while a change is planned: MediConnect set it up outside this screen. Ask MediConnect about it.</p>
          ) : isExtraCharge(current.settings) ? (
            <p className="muted small">These settings cannot be edited here: MediConnect set up this reservation fee as an extra charge, and saving here would make it part of the consultation fee. Ask MediConnect to change them.</p>
          ) : (
            <div ref={editButton}>
              <Button variant="secondary" aria-label={`Edit settings for ${name}`}
                onClick={() => { setNotice(null); setEditing({ base: current, draft: draftFrom(current.settings) }); }}>Edit settings</Button>
            </div>
          )}
        </>
      )}
      <BookingExample clinicId={clinicId} scope={scope} name={name} draft={editing?.draft ?? null} stamp={`${saves}:${current.version}`}
        extraCharge={isExtraCharge(current.settings)} onFormErrors={setErrors} />
    </div>
  );
}

function ConflictNotice({ conflict, onRetry, onDiscard }: { conflict: Conflict; onRetry: () => void; onDiscard: () => void }) {
  if (conflict.failed) {
    return (
      <Notice tone="error">
        <div className="stack">
          <span>These settings were saved somewhere else while you were editing, so yours were not saved. We could not read the saved settings. Your changes are still in the form.</span>
          <Button type="button" variant="secondary" onClick={onRetry}>Read the saved settings</Button>
        </div>
      </Notice>
    );
  }
  if (!conflict.changes) return <Notice tone="warning">These settings were saved somewhere else. Reading the saved settings…</Notice>;
  return (
    <Notice tone="warning">
      <div className="stack">
        <span>These settings were saved somewhere else while you were editing, so yours were not saved. Your changes are still in the form; the rest now shows what is saved. Check, then save again.</span>
        {conflict.changes.length === 0 ? <span>The settings shown here did not change.</span> : (
          <ul className="plain-list" aria-label="Changed since you started editing">
            {conflict.changes.map((c) => (
              <li key={c.group}><strong>{groupLabel(c.group)}</strong>: now “{c.now}” (was “{c.was}”).{c.mine ? ' You changed this too; the form shows yours.' : ''}</li>
            ))}
          </ul>
        )}
        <Button type="button" variant="secondary" onClick={onDiscard}>Drop my changes and show the saved settings</Button>
      </div>
    </Notice>
  );
}

function Fields({ draft, set, isMode, saved, error }: {
  draft: Draft;
  set: (change: Partial<Draft>) => void;
  isMode: boolean;
  /** What the form started from. */
  saved: Settings;
  error: (field: keyof Draft) => string | undefined;
}) {
  const unset = <option value="">{isMode ? 'Same as the location' : 'Not set (standard)'}</option>;
  const hasFee = draft.feeType === 'FIXED' || draft.feeType === 'PERCENT';
  const followup = draft.followRule === 'REDUCED' || draft.followRule === 'WAIVED';
  const deskError = error('desk');
  const remark = deskRemark(isMode, draft);
  // Not set at a location is the platform's deadline, after which the fee is kept.
  const standard = !isMode && draft.cancel === '';
  return (
    <>
      <div className="grid-2">
        <SelectField label="Booking confirmation" autoFocus value={draft.approval} onChange={(e) => set({ approval: e.target.value })} error={error('approval')}>
          {unset}
          <option value="AUTO">Confirmed automatically</option>
          <option value="MANUAL">The clinic approves each booking</option>
        </SelectField>
        <SelectField label="Pay at the clinic" value={draft.payAtClinic} onChange={(e) => set({ payAtClinic: e.target.value })} error={error('payAtClinic')}>
          {unset}
          <option value="true">Yes, patients can pay at the clinic</option>
          <option value="false">No, patients pay online</option>
        </SelectField>
      </div>
      <fieldset className="checks" aria-describedby={deskError ? 'desk-error' : undefined}>
        <legend>Ways to pay at the desk</legend>
        {Object.entries(DESK_METHODS).map(([value, label]) => (
          <label key={value} className="check">
            <input type="checkbox" checked={draft.desk.includes(value)}
              onChange={(e) => set({ desk: e.target.checked ? Object.keys(DESK_METHODS).filter((m) => m === value || draft.desk.includes(m)) : draft.desk.filter((m) => m !== value) })} />
            {label}
          </label>
        ))}
      </fieldset>
      {deskError ? <p id="desk-error" className="field__error" role="alert">{deskError}</p> : null}
      <p className="muted small">Tick none to leave it {isMode ? 'the same as the location' : 'not set (standard)'}.</p>
      {remark ? <p className="muted small">{remark}</p> : null}
      <SelectField label="When the patient cancels" value={draft.cancel} onChange={(e) => set({ cancel: e.target.value })} error={error('cancel')}>
        {unset}
        <option value="FREE">The reservation fee is returned</option>
        <option value="NON_REFUNDABLE">The reservation fee is not returned</option>
        {saved.cancellation_rule === 'DEADLINE' ? <option value="DEADLINE">{describeSetting('cancellation', saved, isMode)}</option> : null}
      </SelectField>
      {standard ? <p className="muted small">{STANDARD_DEADLINE}</p> : null}
      {standard || draft.cancel === 'NON_REFUNDABLE' || draft.cancel === 'DEADLINE' ? (
        <p className="muted small">Only the reservation fee can be kept. A patient gets everything back if they cancel before the clinic has approved the booking, or while it needs a new time because the clinic or doctor changed their schedule.</p>
      ) : null}
      {saved.cancellation_rule === 'DEADLINE' ? <p className="muted small">The number of hours cannot be changed here. If you save another rule, you cannot choose the deadline again here.</p> : null}
      <p className="muted small">{NO_SHOW}</p>
      <div className="grid-2">
        <SelectField label="Reservation fee" value={draft.feeType} onChange={(e) => set({ feeType: e.target.value })} error={error('feeType')}>
          {unset}
          <option value="NONE">No reservation fee</option>
          <option value="FIXED">A fixed amount</option>
          <option value="PERCENT">A percentage of the consultation fee</option>
        </SelectField>
        {draft.feeType === 'FIXED' ? (
          <TextField label="Fee amount (PHP)" inputMode="decimal" value={draft.feeAmount} onChange={(e) => set({ feeAmount: e.target.value })} error={error('feeAmount')} />
        ) : null}
        {draft.feeType === 'PERCENT' ? (
          <TextField label="Fee (% of the consultation fee)" inputMode="decimal" value={draft.feePercent} onChange={(e) => set({ feePercent: e.target.value })} error={error('feePercent')} />
        ) : null}
      </div>
      {hasFee ? (
        <p className="muted small">
          The fee is part of the consultation fee, never an extra charge. <span>HMO visits have no reservation fee.</span>
          {draft.payAtClinic !== 'false' ? <> <span>The reservation fee is always paid online. If patients can pay at the clinic, only the rest is paid there.</span></> : null}
        </p>
      ) : null}
      <SelectField label="Follow-up visits" value={draft.followRule} onChange={(e) => set({ followRule: e.target.value })} error={error('followRule')}>
        {unset}
        <option value="STANDARD">Same reservation fee as any visit</option>
        <option value="REDUCED">A smaller reservation fee</option>
        <option value="WAIVED">No reservation fee</option>
      </SelectField>
      {followup ? (
        <div className="grid-2">
          {draft.followRule === 'REDUCED' ? (
            <TextField label="A follow-up pays (% of the reservation fee)" inputMode="decimal" value={draft.followPercent} onChange={(e) => set({ followPercent: e.target.value })} error={error('followPercent')} />
          ) : null}
          <SelectField label="This applies when the new booking is for" value={draft.followApplies} onChange={(e) => set({ followApplies: e.target.value })} error={error('followApplies')}>
            <option value="">Choose</option>
            <option value="FOLLOW_UP_SERVICES">Follow-up services only</option>
            <option value="ANY_SERVICE">Any service</option>
          </SelectField>
          <SelectField label="The earlier visit was with" value={draft.followScope} onChange={(e) => set({ followScope: e.target.value })} error={error('followScope')}>
            <option value="">Choose</option>
            <option value="DOCTOR">The same doctor</option>
            <option value="CLINIC">Any doctor at this clinic</option>
          </SelectField>
          <TextField label="Within how many days (optional)" inputMode="numeric" hint="Counts completed appointments only, not walk-ins. Leave empty for no time limit." value={draft.followDays} onChange={(e) => set({ followDays: e.target.value })} error={error('followDays')} />
        </div>
      ) : null}
    </>
  );
}

function History({ clinicId, saves, nameOf, members, inForce }: {
  clinicId: string;
  saves: number;
  nameOf: (v: PolicyVersion) => Named;
  members: ClinicDetail['members'];
  inForce: Record<string, string | null>;
}) {
  const { account } = useSession();
  const [page, setPage] = useState(1);
  const { data, error, loading, stale, reload } = useLoad(() => readHistory(clinicId, page), [clinicId, page, saves]);

  const who = (userId: string | null) => {
    if (userId === null) return 'MediConnect';
    if (userId === account?.id) return 'You';
    const member = members.find((m) => m.user_id === userId);
    return member?.name ?? member?.email ?? 'Someone not on your staff list';
  };

  return (
    <section className="card" aria-labelledby="history-title">
      <h2 id="history-title" className="card__title">History</h2>
      {loading && !data ? <StateMessage state="loading" message="Loading history" /> : null}
      {error ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      {data && data.rows.length === 0 && !error ? <p className="muted">Nothing has been saved yet.</p> : null}
      {data && data.rows.length > 0 ? (
        <>
          <Results stale={stale}>
            <ul className="history" aria-label="Changes">
              {data.rows.map((v) => {
                const scope = nameOf(v);
                const isMode = v.scope_type === 'SERVICE_MODE';
                const later = startsLater(v.effective_from, serverNow());
                return (
                  <li key={`${v.scope_id}-${v.version}`} className="doc">
                    <p className="doc__title">{scope.name}</p>
                    <p className="muted small">{later ? 'Starts ' : ''}{formatDateTime(v.effective_from, scope.timezone)} · {who(v.changed_by)}</p>
                    {inForce[scopeKey(v.scope_type, v.scope_id)] === v.effective_from ? <p><Badge tone="success">In force now</Badge></p> : null}
                    {groupsOf(v.changed).length === 0 ? <p>Other settings changed</p> : (
                      <dl className="details">
                        {groupsOf(v.changed).map((g) => <Row key={g} group={g} value={describeSetting(g, v.settings, isMode)} />)}
                      </dl>
                    )}
                  </li>
                );
              })}
            </ul>
          </Results>
          <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} />
        </>
      ) : null}
    </section>
  );
}
