'use client';

/** The frame of the desk lists (refunds, discounts): managers see their own locations, platform roles with `payments.view` all. */
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { Badge, Button, Card, PageHeader, Pagination, Results, StateMessage } from '@/components/ui';
import { formatDateTime, userMessage } from '@/lib/api';
import { VIEW_ROLES } from '@/lib/clinic-payments';
import { hasRole, useSession } from '@/lib/session';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };
type Clinic = { id: string; name: string };
interface Row {
  appointment_id: string;
  reference_code: string;
  clinic: Clinic;
  location: { name: string };
  starts_at: string;
  timezone: string;
}

export function DeskList<T extends Row>(props: ListProps<T>) {
  const { account } = useSession();
  if (!hasRole(account, ...VIEW_ROLES)) {
    return <StateMessage state="error" message="You do not have permission to view clinic payments." />;
  }
  return <List {...props} />;
}

interface ListProps<T> {
  title: string;
  description: string;
  empty: string;
  loadingText: string;
  /** Read again when this changes; `filters` calls `changed` to go back to the first page. */
  filter: string;
  filters?: (changed: () => void) => ReactNode;
  load: (query: { page: number; per_page: number; clinic_id?: string }) => Promise<{ rows: T[]; result: { data?: unknown } }>;
  rowKey: (row: T) => string;
  children: (row: T) => ReactNode;
  above?: ReactNode;
  after?: ReactNode;
}

function List<T extends Row>({ title, description, empty, loadingText, filter, filters, load, rowKey, children, above, after }: ListProps<T>) {
  const { account } = useSession();
  const [clinic, setClinic] = useState<Clinic | null>(null);
  const [page, setPage] = useState(1);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const { rows, result } = await load({ page, per_page: 25, clinic_id: clinic?.id });
    const meta = (result.data as { meta?: Meta } | undefined)?.meta;
    // A void can leave the page past the end of the list.
    if (meta && page > Math.max(1, meta.last_page)) setPage(Math.max(1, meta.last_page));
    return { rows, meta };
  }, [page, clinic?.id, filter]);
  const only = (next: Clinic | null) => { setClinic(next); setPage(1); };

  return (
    <>
      <PageHeader
        title={title}
        description={description}
        actions={<div className="row-actions"><Link href="/clinic-payments" className="button-link">Clinic payments</Link><Button variant="secondary" loading={loading && Boolean(data)} onClick={reload}>Refresh</Button></div>}
      />
      {above}
      {filters ? <div className="filters">{filters(() => setPage(1))}</div> : null}
      {clinic ? (
        <div className="row-actions">
          <Badge tone="info">Only {clinic.name}</Badge>
          <Button variant="ghost" onClick={() => only(null)}>Show all clinics</Button>
        </div>
      ) : null}
      {loading && !data ? <StateMessage state="loading" message={loadingText} /> : null}
      {error ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && data.rows.length === 0 ? <StateMessage state="empty" message={empty} /> : null}
        {!error ? data?.rows.map((row) => (
          <Card key={rowKey(row)} title={`Visit ${row.reference_code}`}>
            {children(row)}
            {hasRole(account, 'CLINIC_MANAGER') || !clinic ? (
              <div className="row-actions">
                {!clinic ? <Button variant="ghost" onClick={() => only(row.clinic)} aria-label={`Show only this clinic: ${row.clinic.name} (from visit ${row.reference_code})`}>Show only this clinic</Button> : null}
                {hasRole(account, 'CLINIC_MANAGER') ? <Link href={`/appointments/${row.appointment_id}`} className="button-link" aria-label={`Open visit ${row.reference_code}`}>Open visit</Link> : null}
              </div>
            ) : null}
          </Card>
        )) : null}
      </Results>
      {!error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
      {after}
    </>
  );
}

/** Which visit a row is about, then the row's own lines. */
export function RowDetails({ row, children }: { row: Row; children: ReactNode }) {
  return (
    <dl className="details">
      <dt>Clinic</dt><dd>{row.clinic.name}, {row.location.name}</dd>
      <dt>Visit time</dt><dd>{formatDateTime(row.starts_at, row.timezone)} ({row.timezone})</dd>
      {children}
    </dl>
  );
}
