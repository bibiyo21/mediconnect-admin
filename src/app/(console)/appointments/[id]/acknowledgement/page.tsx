'use client';

/**
 * The payment acknowledgement of a visit, to print for the patient (booking fees increment 14; texts from
 * booking-fees-wording-5.md). The server's figures only; it is not an official receipt. No patient name.
 */
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button, Card, PageHeader, StateMessage } from '@/components/ui';
import { api, ApiError, formatDateTime, unwrap, userMessage } from '@/lib/api';
import { DISCOUNT_NAMES, methodName, money, type Acknowledgement } from '@/lib/desk';
import { useLoad } from '@/lib/useLoad';

const ASK = 'Ask the clinic for an official receipt.';

export default function PaymentAcknowledgement() {
  const { id } = useParams<{ id: string }>();
  const { data, error, loading, reload } = useLoad(async () =>
    unwrap(await api.GET('/appointments/{id}/payment-acknowledgement', { params: { path: { id } } })) as Acknowledgement, [id]);
  const nothing = error instanceof ApiError && error.reasonCode === 'nothing_paid';

  return (
    <>
      <div className="no-print">
        <PageHeader
          title="Payment acknowledgement"
          actions={<div className="row-actions"><Link href={`/appointments/${id}`} className="button-link">Back to the visit</Link>{data && !error ? <Button onClick={() => window.print()}>Print</Button> : null}</div>}
        />
      </div>
      {loading && !data ? <StateMessage state="loading" message="Loading the payment acknowledgement" /> : null}
      {nothing ? <StateMessage state="empty" message="Nothing has been paid for this visit yet." /> : null}
      {error && !nothing ? <StateMessage state="error" message={userMessage(error)} onRetry={reload} /> : null}
      {data && !error ? <Paper ack={data} /> : null}
    </>
  );
}

function Paper({ ack }: { ack: Acknowledgement }) {
  const sum = (amount: number) => money(amount, ack.currency);
  const when = (iso: string) => formatDateTime(iso, ack.timezone);
  const line = (at: string, how: string | null, amount: number) => ({ text: [when(at), how].filter(Boolean).join(', '), amount });
  const online = ack.payments.filter((p) => p.channel === 'ONLINE').map((p) => line(p.paid_at, methodName(p.channel, p.method), p.amount));
  const clinic = ack.payments.filter((p) => p.channel === 'CLINIC').map((p) => line(p.paid_at, methodName(p.channel, p.method), p.amount));
  const discounts = ack.discounts.map((d) => line(d.recorded_at, DISCOUNT_NAMES[d.kind], d.amount));
  const back = ack.given_back.map((g) => line(g.at, methodName(g.channel, g.method), g.amount));

  return (
    <Card>
      <p><strong>{ack.notice}</strong></p>
      <dl className="details">
        <dt>Number</dt><dd>{ack.number}</dd>
        {ack.clinic ? <><dt>Clinic</dt><dd>{ack.clinic.name}</dd></> : null}
        {ack.location ? <><dt>Location</dt><dd>{ack.location.name}</dd></> : null}
        {ack.service ? <><dt>Service</dt><dd>{ack.service.name}</dd></> : null}
        <dt>Visit date</dt><dd>{when(ack.visit_starts_at)}</dd>
      </dl>
      <Lines title="Paid online" lines={online} sum={sum} />
      <Lines title="Paid at the clinic" lines={clinic} sum={sum} />
      <Lines title="Discount" lines={discounts} sum={sum} />
      <Lines title="Given back" lines={back} sum={sum} />
      <dl className="details">
        <dt>Total paid</dt><dd><strong>{sum(ack.total_paid)}</strong></dd>
        {ack.due_at_clinic !== null && ack.due_at_clinic > 0 ? <><dt>Still to pay at the clinic</dt><dd><strong>{sum(ack.due_at_clinic)}</strong></dd></> : null}
      </dl>
      <p><strong>{ASK}</strong></p>
    </Card>
  );
}

function Lines({ title, lines, sum }: { title: string; lines: { text: string; amount: number }[]; sum: (amount: number) => string }) {
  if (!lines.length) return null;
  return (
    <div>
      <h2 className="card__title">{title}</h2>
      <ul className="settings-list" aria-label={title}>
        {lines.map((l, i) => <li key={i}><span>{l.text}</span><strong className="nowrap">{sum(l.amount)}</strong></li>)}
      </ul>
    </div>
  );
}
