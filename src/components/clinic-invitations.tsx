'use client';

import { useEffect, useRef, useState } from 'react';
import { ActionDialog } from './payouts';
import { Badge, Button, Notice, Pagination, Results, StateMessage } from './ui';
import { api, ApiError, formatDateTime, prepareWrites, unwrap, userMessage } from '@/lib/api';
import type { ClinicDetail, ClinicInvitation } from '@/lib/clinics';
import { outcomeUnknown } from '@/lib/refunds';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };

/**
 * The invitations a clinic is waiting on (HAG-125). The server never says whether an address has an account or
 * what its owner did short of accepting, so nothing here may suggest either.
 *
 * `sent` goes up after each invitation from the form: the list is then read again from its first page.
 * `onGone`: an invitation closed under us, so the clinic's staff list may have changed too.
 */
export function WaitingInvitations({ clinic, sent, onGone }: { clinic: ClinicDetail; sent: number; onGone: () => void }) {
  const [page, setPage] = useState(1);
  const [seen, setSeen] = useState(sent);
  if (seen !== sent) {
    setSeen(sent);
    setPage(1);
  }
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/clinics/{clinicId}/member-invitations', { params: { path: { clinicId: clinic.id }, query: { page, per_page: 25 } } });
    return { rows: unwrap(result), meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [clinic.id, page, sent]);

  const [target, setTarget] = useState<ClinicInvitation | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [outcome, setOutcome] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);
  const outcomeBox = useRef<HTMLDivElement>(null);
  // The row that was pressed is usually gone afterwards, so the focus goes to what happened.
  useEffect(() => {
    if (outcome) outcomeBox.current?.focus();
  }, [outcome]);

  const finish = (tone: 'success' | 'warning', text: string) => {
    setTarget(null);
    setOutcome({ tone, text });
    reload();
  };

  const withdraw = async (invitation: ClinicInvitation) => {
    setBusy(true);
    setFailure(null);
    let asked = false;
    try {
      await prepareWrites();
      asked = true;
      unwrap(await api.DELETE('/clinics/{clinicId}/member-invitations/{invitationId}', { params: { path: { clinicId: clinic.id, invitationId: invitation.id } } }));
      finish('success', 'Invitation withdrawn.');
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'INVALID_STATE_TRANSITION' || e.status === 404)) {
        finish('warning', 'This invitation is no longer open.');
        onGone();
      } else if (asked && outcomeUnknown(e)) {
        finish('warning', 'We do not know if the invitation was withdrawn. Check the Waiting list before trying again.');
      } else {
        setFailure(e);
      }
    } finally {
      setBusy(false);
    }
  };

  const where = (id: string | null) => (id === null ? 'Every location' : (clinic.locations.find((l) => l.id === id)?.name ?? 'One location'));
  const rows = data?.rows ?? [];

  return (
    <>
      <h3>Waiting</h3>
      <div ref={outcomeBox} tabIndex={-1} className="outcome">
        {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      </div>
      {loading && !data ? <StateMessage state="loading" message="Loading invitations" /> : null}
      {error ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && rows.length === 0 ? <p className="muted">No invitations are waiting.</p> : null}
        {!error && rows.length > 0 ? (
          <ul className="settings-list" aria-label="Waiting invitations">
            {rows.map((i) => (
              <li key={i.id} className="assignment">
                <span>
                  {i.contact} <Badge tone="info">{i.member_role === 'CLINIC_MANAGER' ? 'Manager' : 'Staff'}</Badge>
                  <span className="muted small"> · {where(i.clinic_location_id)} · Sent {formatDateTime(i.invited_at)} · Ends {formatDateTime(i.expires_at)}</span>
                </span>
                <Button variant="ghost" disabled={loading} aria-label={`Withdraw the invitation to ${i.contact}`} onClick={() => { setFailure(null); setOutcome(null); setTarget(i); }}>Withdraw</Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Results>
      {!error && data?.meta && (data.meta.last_page > 1 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}

      <ActionDialog
        open={target !== null} title="Withdraw this invitation?" submitLabel="Withdraw invitation" variant="danger" busy={busy} unknown={false}
        failure={failure ? { tone: 'error', text: userMessage(failure) } : null}
        onSubmit={() => { if (target) void withdraw(target); }} onClose={() => setTarget(null)}
      >
        {target ? <p><strong>{target.contact}</strong>, {target.member_role === 'CLINIC_MANAGER' ? 'manager' : 'front desk staff'}, {target.clinic_location_id === null ? 'every location' : where(target.clinic_location_id)}. They will not be able to accept it. You can invite them again.</p> : null}
      </ActionDialog>
    </>
  );
}
