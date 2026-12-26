'use client';

import { useState, type FormEvent } from 'react';
import { Card, Notice, PageHeader, StateMessage, TextField, Button, Results } from '@/components/ui';
import { api, ApiError, unwrap, userMessage } from '@/lib/api';
import { APPOINTMENT_STATUS, type AppointmentStatus } from '@/lib/appointments';
import { STATUS as REFUND_STATUS } from '@/lib/refunds';
import {
  BOOKING_NOTE, CAPTURED_NOTE, CLINIC_PAYMENTS_NOTE, MAX_REPORT_DAYS, OUTSIDE_BOOKS_NOTE, REFUNDS_NOTE, defaultPeriod, formatDay, formatMoney, outsideAmount, validatePeriod,
  type OperationalReport, type Period, type PeriodErrors,
} from '@/lib/reports';
import { useLoad } from '@/lib/useLoad';

const STATUSES = Object.keys(APPOINTMENT_STATUS) as AppointmentStatus[];

/** Booking counts always; money only when the API returns it (null means withheld for this role). */
export default function Reports() {
  const [draft, setDraft] = useState<Period>(() => defaultPeriod());
  const [applied, setApplied] = useState<Period>(draft);
  const [errors, setErrors] = useState<PeriodErrors>({});

  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/reports', { params: { query: { from: applied.from, to: applied.to } } });
    return unwrap(result) as OperationalReport;
  }, [applied.from, applied.to]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const problem = validatePeriod(draft);
    setErrors(problem);
    if (problem.from || problem.to || problem.form) return;
    setApplied(draft);
  };

  return (
    <>
      <PageHeader
        title="Reports"
        description="Booking counts and payment totals for a period, in Manila time. Figures are as recorded now."
      />

      <form className="filters" onSubmit={submit} role="search" aria-label="Choose report period" noValidate>
        <TextField
          label="From" type="date" required value={draft.from} error={errors.from}
          onChange={(e) => setDraft({ ...draft, from: e.target.value })}
        />
        <TextField
          label="To" type="date" required value={draft.to} error={errors.to}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })}
        />
        <Button type="submit" variant="secondary" pending={loading && Boolean(data)}>Show report</Button>
        <p className="filters__help muted">Both days are included. A report covers at most {MAX_REPORT_DAYS} days.</p>
      </form>
      {errors.form ? <Notice tone="error">{errors.form}</Notice> : null}

      {loading && !data ? <StateMessage state="loading" message="Loading report" /> : null}
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      <Results stale={stale}>{data && !error ? <ReportBody report={data} /> : null}</Results>
    </>
  );
}

function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error instanceof ApiError && error.status === 403) {
    return <StateMessage state="error" message="You do not have permission to view reports." />;
  }
  if (error instanceof ApiError && error.status === 429) {
    return <StateMessage state="error" message="Too many report requests. Wait a minute, then try again." onRetry={onRetry} />;
  }
  return <StateMessage state="error" message={userMessage(error)} onRetry={onRetry} />;
}

function ReportBody({ report }: { report: OperationalReport }) {
  const { period, bookings, money } = report;
  const scopeText = report.scope === 'GLOBAL'
    ? 'Platform-wide figures.'
    : 'Only your own appointments and the appointments at your clinics.';

  return (
    <>
      <p className="muted">
        Period: {formatDay(period.from)} to {formatDay(period.to)} ({period.timezone}). {scopeText}
      </p>

      <div className="stats">
        <Card title="Bookings made">
          <p className="stat">{bookings.total}</p>
          <p className="muted">In this period</p>
        </Card>
        <Card title="Reached confirmed">
          <p className="stat">{bookings.reached_confirmed}</p>
          <p className="muted">Confirmed at some point, including ones later cancelled</p>
        </Card>
        <Card title="Completed">
          <p className="stat">{bookings.by_status.COMPLETED}</p>
          <p className="muted">Status now</p>
        </Card>
      </div>

      <Card title="Bookings by status">
        <p className="muted">{BOOKING_NOTE}</p>
        {bookings.total === 0 ? (
          <StateMessage state="empty" message="No bookings were made in this period." />
        ) : (
          <div className="table-wrap" role="region" aria-label="Bookings by status table" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Status</th>
                  <th scope="col">Bookings</th>
                </tr>
              </thead>
              <tbody>
                {STATUSES.map((status) => (
                  <tr key={status}>
                    <td>{APPOINTMENT_STATUS[status].label}</td>
                    <td>{bookings.by_status[status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {money === null ? (
        <Notice tone="info">Amounts are not shown for your role. Booking counts above are all you can see here.</Notice>
      ) : (
        <>
          <Card title="Captured payments (gross)">
            <p className="muted">{CAPTURED_NOTE}</p>
            {money.captured.length === 0 ? (
              <StateMessage state="empty" message="No payments were captured in this period." />
            ) : (
              <div className="table-wrap" role="region" aria-label="Captured payments table" tabIndex={0}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Currency</th>
                      <th scope="col">Payments</th>
                      <th scope="col">Amount (gross)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.captured.map((row) => (
                      <tr key={row.currency}>
                        <td>{row.currency}</td>
                        <td>{row.count}</td>
                        <td className="nowrap">{formatMoney(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Paid at clinics">
            <p className="muted">{CLINIC_PAYMENTS_NOTE}{report.scope === 'GLOBAL' ? '' : ' Commission owed can cover fewer payments than the amount collected.'}</p>
            {money.clinic_payments.length === 0 ? (
              <StateMessage state="empty" message="No clinic payments were recorded in this period." />
            ) : (
              <div className="table-wrap" role="region" aria-label="Clinic payments table" tabIndex={0}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Currency</th>
                      <th scope="col">Records</th>
                      <th scope="col">Collected by clinics</th>
                      <th scope="col">Commission owed (not received)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.clinic_payments.map((row) => (
                      <tr key={row.currency}>
                        <td>{row.currency}</td>
                        <td>{row.count}</td>
                        <td className="nowrap">{row.collected_formatted}</td>
                        <td className="nowrap">{row.commission_owed_formatted ?? 'Not shown for your role'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {money.clinic_refunds?.map((row) => (
              <p key={row.currency}>
                Given back at the desk: <strong>{row.formatted}</strong>{money.clinic_payments.some((paid) => paid.currency === row.currency) ? '. Collected still includes it.' : ''}
              </p>
            ))}
          </Card>

          <Card title="Refunds by state">
            <p className="muted">{REFUNDS_NOTE}</p>
            {money.refunds.length === 0 ? (
              <StateMessage state="empty" message="No refunds were requested in this period." />
            ) : (
              <div className="table-wrap" role="region" aria-label="Refunds by state table" tabIndex={0}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">State now</th>
                      <th scope="col">Currency</th>
                      <th scope="col">Refunds</th>
                      <th scope="col">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.refunds.map((row) => (
                      <tr key={`${row.status}-${row.currency}`}>
                        <td>{REFUND_STATUS[row.status].label}</td>
                        <td>{row.currency}</td>
                        <td>{row.count}</td>
                        <td className="nowrap">{formatMoney(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card title="Not in MediConnect's books">
            <p className="muted">{OUTSIDE_BOOKS_NOTE}</p>
            {money.outside_books.length === 0 ? (
              <StateMessage state="empty" message="No refunds requested in this period differ from the payment provider's statement." />
            ) : (
              <div className="table-wrap" role="region" aria-label="Not in the books table" tabIndex={0}>
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Currency</th>
                      <th scope="col">Refunds</th>
                      <th scope="col">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {money.outside_books.map((row) => (
                      <tr key={row.currency}>
                        <td>{row.currency || 'Not named'}</td>
                        <td>{row.count}</td>
                        <td className="nowrap">{outsideAmount(row)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}
