'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { Badge, Button, Notice, PageHeader, Pagination, SelectField, StateMessage, TextField, Results } from '@/components/ui';
import { api, ApiError, formatDateTime, unwrap, userMessage } from '@/lib/api';
import { STATUS, UUID, money, short, type PayoutStatus } from '@/lib/payouts';
import { useLoad } from '@/lib/useLoad';

/** Manual doctor payouts: Finance records transfers made outside MediConnect. This list only reads. */
export default function Payouts() {
  const router = useRouter();
  const [status, setStatus] = useState<PayoutStatus | ''>('');
  const [doctor, setDoctor] = useState('');
  const [doctorFilter, setDoctorFilter] = useState('');
  const [doctorError, setDoctorError] = useState<string | undefined>();
  const [page, setPage] = useState(1);

  const { data, error, loading, stale, reload } = useLoad(async () => {
    const query = { page, per_page: 25, ...(status ? { status } : {}), ...(doctorFilter ? { doctor_profile_id: doctorFilter } : {}) };
    const result = await api.GET('/admin/payouts', { params: { query } });
    return { rows: unwrap(result), doctorFilter, meta: (result.data as { meta?: { page: number; last_page: number; total: number } } | undefined)?.meta };
  }, [status, doctorFilter, page]);

  const check = (): string | null => {
    const id = doctor.trim().toLowerCase();
    if (id && !UUID.test(id)) {
      setDoctorError('Enter the doctor profile ID exactly as shown on a payout, for example 01a1ec01-0000-7000-8000-00000000d001.');
      return null;
    }
    setDoctorError(undefined);
    return id;
  };

  const filter = (event: FormEvent) => {
    event.preventDefault();
    const id = check();
    if (id === null) return;
    setPage(1);
    setDoctorFilter(id);
  };

  const open = () => {
    const id = check();
    if (id === null) return;
    if (!id) { setDoctorError('Enter a doctor profile ID first.'); return; }
    router.push(`/payouts/doctors/${id}`);
  };

  const rows = data?.rows ?? [];
  const forbidden = error instanceof ApiError && error.status === 403;

  return (
    <>
      <PageHeader
        title="Payouts"
        description="Payouts to doctors are made by bank transfer outside MediConnect. Here a transfer is prepared, approved by a second person, and recorded once it has been made."
      />

      <form className="filters" onSubmit={filter} role="search" aria-label="Filter payouts">
        <SelectField label="Status" value={status} onChange={(e) => { setStatus(e.target.value as PayoutStatus | ''); setPage(1); }}>
          <option value="">Any status</option>
          {(['DRAFT', 'APPROVED', 'PAID', 'CANCELLED'] as PayoutStatus[]).map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </SelectField>
        <TextField
          label="Doctor profile ID" value={doctor} error={doctorError} autoComplete="off" spellCheck={false}
          hint="Filter by one doctor, or open that doctor's payout account to set it up or start a payout."
          onChange={(e) => setDoctor(e.target.value)}
        />
        <Button type="submit" variant="secondary" pending={stale && data?.doctorFilter !== doctorFilter}>Filter payouts</Button>
        <Button type="button" variant="secondary" onClick={open}>Open payout account</Button>
      </form>

      {loading && !data ? <StateMessage state="loading" message="Loading payouts" /> : null}
      {forbidden ? <Notice tone="error">You do not have permission to see payouts.</Notice> : null}
      {error && !forbidden ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && rows.length === 0 ? <StateMessage state="empty" message="No payouts match these filters." /> : null}
        {!error && rows.length > 0 ? (
          <div className="table-wrap" role="region" aria-label="Payouts table" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Payout</th>
                  <th scope="col">Doctor</th>
                  <th scope="col">Amount</th>
                  <th scope="col">Status</th>
                  <th scope="col">Created</th>
                  <th scope="col">Account</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td><Link href={`/payouts/${p.id}`}>{`Payout ${short(p.id)}`}</Link></td>
                    <td>{p.doctor_name ?? 'Doctor'} <Link href={`/payouts/doctors/${p.doctor_profile_id}`} aria-label={`Payout account of ${p.doctor_name ?? 'doctor'} (${short(p.doctor_profile_id)})`}>account</Link></td>
                    <td className="nowrap">{money(p.amount)}</td>
                    <td><Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge></td>
                    <td>{formatDateTime(p.created_at)}</td>
                    <td>{p.account ? <>{p.account.masked_number}{p.account.verification_status === 'VERIFIED' ? '' : ' (not verified)'}</> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Results>
      {!error && data?.meta && (rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
    </>
  );
}
