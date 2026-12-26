'use client';

/** Money clinics gave back, or were asked to, from what was paid at their desks (booking fees increment 14). No patient name. */
import { useState } from 'react';
import { DeskList, RowDetails } from '@/components/desk-list';
import { Badge, SelectField } from '@/components/ui';
import { api, formatDateTime, unwrap } from '@/lib/api';
import { PAYMENT_METHODS } from '@/lib/clinic-payments';
import { money, REFUND_REASONS, REFUND_STATES, type DeskRefund, type DeskRefundRow } from '@/lib/desk';

export default function DeskRefunds() {
  const [status, setStatus] = useState<DeskRefund['status'] | ''>('');
  return (
    <DeskList<DeskRefundRow>
      title="Desk refunds"
      description="Money a clinic gives back from what was paid at its desk. MediConnect moves no money."
      empty={status ? 'No desk refunds in this state.' : 'No desk refunds yet.'}
      loadingText="Loading desk refunds"
      filter={status}
      filters={(changed) => (
        <SelectField label="State" value={status} onChange={(e) => { setStatus(e.target.value as DeskRefund['status'] | ''); changed(); }}>
          <option value="">All</option>
          {Object.entries(REFUND_STATES).map(([value, { label }]) => <option key={value} value={value}>{label}</option>)}
        </SelectField>
      )}
      load={async (query) => {
        const result = await api.GET('/admin/clinic-refunds', { params: { query: { ...query, status: status || undefined } } });
        return { rows: unwrap(result) as DeskRefundRow[], result };
      }}
      rowKey={(r) => r.refund.id}
    >
      {(r) => (
        <>
          <div className="badges"><Badge tone={REFUND_STATES[r.refund.status].tone}>{REFUND_STATES[r.refund.status].label}</Badge></div>
          <RowDetails row={r}>
            <dt>Amount</dt><dd><strong>{money(r.refund.amount, r.refund.currency)}</strong></dd>
            <dt>How it is given back</dt><dd>{PAYMENT_METHODS[r.refund.method]}</dd>
            <dt>Reason</dt><dd>{REFUND_REASONS[r.refund.reason]}</dd>
            <dt>Asked</dt><dd>{formatDateTime(r.refund.requested_at)} (Manila)</dd>
            {r.refund.decided_at ? <><dt>Decided</dt><dd>{formatDateTime(r.refund.decided_at)} (Manila)</dd></> : null}
          </RowDetails>
        </>
      )}
    </DeskList>
  );
}
