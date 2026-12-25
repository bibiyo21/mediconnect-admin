'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Badge, Button, Card, Notice } from '@/components/ui';
import { useWaiting } from '@/components/waiting';
import { formatDateTime } from '@/lib/api';
import { countText, timeLeft } from '@/lib/approvals';
import { paidOnlineText, RETURNED_TEXT } from '@/lib/booking-fees';
import { patientName, type Appointment } from '@/lib/appointments';

/** "Answer by 10 Jan 2027, 9:00 AM (Asia/Manila), 5 hours left". */
export function AnswerBy({ appointment, now }: { appointment: Pick<Appointment, 'confirm_by' | 'timezone'>; now: number }) {
  if (!appointment.confirm_by) return null;
  const left = timeLeft(appointment.confirm_by, now);
  return <>Answer by <strong>{formatDateTime(appointment.confirm_by, appointment.timezone)}</strong> ({appointment.timezone}), {left ? `${left} left` : 'time has passed'}</>;
}

/**
 * The bookings that wait for an answer at all of the person's clinic locations, whatever the list below is filtered to. Nothing when none
 * wait. Each names its clinic when the person works at several: two locations can have the same name.
 */
export function WaitingBookings({ severalClinics }: { severalClinics: boolean }) {
  const { count, atLeast, rows, more, unchecked, now, refresh, refreshing } = useWaiting();
  // Refresh goes away once bookings are listed again: the keyboard goes to the first of them.
  const list = useRef<HTMLUListElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    // Any answer ends the press, also one with nothing to go to: a booking that appears later must not take the keyboard.
    if (!pressed.current || refreshing) return;
    pressed.current = false;
    list.current?.querySelector('a')?.focus();
  }, [rows, refreshing]);
  const note = unchecked ? (
    <Notice>
      <div className="stack">
        <span>We could not check for bookings that wait for an answer.</span>
        <Button variant="secondary" onClick={refresh}>Check again</Button>
      </div>
    </Notice>
  ) : null;
  if (count === null || !rows || (rows.length === 0 && count === 0)) return note;
  return (
    <>
      <Card title={`Waiting for your answer (${countText(count, atLeast)})`}>
        <p className="muted small">A booking that nobody answers in time expires, and the time is released.</p>
        <ul className="doc-list" ref={list}>
          {rows.map((a) => (
            <li key={a.id} className="doc">
              <div className="doc__head">
                <p className="doc__title">{formatDateTime(a.starts_at, a.timezone)} · {patientName(a)}</p>
                <span className="muted small">{a.reference_code}</span>
              </div>
              {a.needs_rescheduling ? <p><Badge tone="warning">Needs a new time</Badge></p> : null}
              <p><AnswerBy appointment={a} now={now} /></p>
              {paidOnlineText(a) ? <p>{paidOnlineText(a)} {RETURNED_TEXT}</p> : null}
              <p className="muted small">{[a.doctor.display_name, a.service.name, severalClinics ? a.location?.clinic_name : null, a.location?.name ?? 'Online'].filter(Boolean).join(' · ')}</p>
              <p><Link href={`/appointments/${a.id}`} className="button-link" aria-label={`Review and answer booking ${a.reference_code}`}>Review and answer</Link></p>
            </li>
          ))}
        </ul>
        {rows.length === 0 ? (
          <div className="stack">
            <p>There are more. Refresh to see them.</p>
            <div><Button variant="secondary" pending={refreshing} onClick={() => { pressed.current = true; refresh(); }}>Refresh</Button></div>
          </div>
        ) : more ? <p className="muted small">There are more. Choose {severalClinics ? 'each clinic and ' : ''}“Waiting for confirmation” under Status, with all your locations and no To date.</p> : null}
      </Card>
    </>
  );
}
