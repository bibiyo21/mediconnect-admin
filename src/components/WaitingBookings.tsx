'use client';

import Link from 'next/link';
import { Badge, Button, Card, Notice } from '@/components/ui';
import { useNow, useWaiting } from '@/components/waiting';
import { formatDateTime } from '@/lib/api';
import { countText, timeLeft } from '@/lib/approvals';
import { patientName, type Appointment } from '@/lib/appointments';

/** "Answer by 10 Jan 2027, 9:00 AM (Asia/Manila), 5 hours left". */
export function AnswerBy({ appointment, now }: { appointment: Pick<Appointment, 'confirm_by' | 'timezone'>; now: number }) {
  if (!appointment.confirm_by) return null;
  const left = timeLeft(appointment.confirm_by, now);
  return <>Answer by <strong>{formatDateTime(appointment.confirm_by, appointment.timezone)}</strong> ({appointment.timezone}), {left ? `${left} left` : 'time has passed'}</>;
}

/** The bookings that wait for an answer at all of the person's clinic locations, whatever the list below is filtered to. Nothing when none wait. */
export function WaitingBookings() {
  const { rows, more, unchecked, severalClinics, refresh } = useWaiting();
  const now = useNow(Boolean(rows?.length));
  const note = unchecked ? (
    <Notice>
      <div className="stack">
        <span>{unchecked === 'some' ? 'We could not check every clinic for bookings that wait for an answer.' : 'We could not check for bookings that wait for an answer.'}</span>
        <Button variant="secondary" onClick={refresh}>Check again</Button>
      </div>
    </Notice>
  ) : null;
  if (!rows?.length) return note;
  return (
    <>
      {note}
      <Card title={`Waiting for your answer (${countText(rows.length, more || unchecked === 'some')})`}>
        <p className="muted small">A booking that nobody answers in time expires, and the time is released.</p>
        <ul className="doc-list">
          {rows.map((a) => (
            <li key={a.id} className="doc">
              <div className="doc__head">
                <p className="doc__title">{formatDateTime(a.starts_at, a.timezone)} · {patientName(a)}</p>
                <span className="muted small">{a.reference_code}</span>
              </div>
              {a.needs_rescheduling ? <p><Badge tone="warning">Needs a new time</Badge></p> : null}
              <p><AnswerBy appointment={a} now={now} /></p>
              <p className="muted small">{[a.doctor.display_name, a.service.name, severalClinics ? a.location?.clinic_name : null, a.location?.name ?? 'Online'].filter(Boolean).join(' · ')}</p>
              <p><Link href={`/appointments/${a.id}`} className="button-link" aria-label={`Review and answer booking ${a.reference_code}`}>Review and answer</Link></p>
            </li>
          ))}
        </ul>
        {more ? <p className="muted small">There are more. Choose {severalClinics ? 'each clinic and ' : ''}“Waiting for confirmation” under Status, with all your locations and no To date.</p> : null}
      </Card>
    </>
  );
}
