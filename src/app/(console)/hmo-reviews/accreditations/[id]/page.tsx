'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { type Outcome } from '@/components/hmo';
import { ReviewActions } from '@/components/hmo-review';
import { Badge, Button, Card, Notice, PageHeader, StateMessage } from '@/components/ui';
import { api, ApiError, formatDateTime, unwrap } from '@/lib/api';
import { DOCUMENT_TYPES, SCAN, saveDocument } from '@/lib/hmo-documents';
import { hmoMessage, VERIFICATION, type Accreditation } from '@/lib/hmos';
import type { ClinicDetail } from '@/lib/clinics';
import { useLoad } from '@/lib/useLoad';

export default function AccreditationReview() {
  const { id } = useParams<{ id: string }>();
  const { data: a, error, loading, reload } = useLoad(async () => unwrap(await api.GET('/admin/hmo-reviews/accreditations/{id}', { params: { path: { id } } })) as Accreditation, [id]);
  const { data: clinic, error: clinicError, reload: reloadClinic } = useLoad(async () => (a ? unwrap(await api.GET('/clinics/{clinicId}/management', { params: { path: { clinicId: a.clinic_id } } })) as ClinicDetail : null), [a?.clinic_id ?? null]);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  if (loading && !a) return <StateMessage state="loading" message="Loading accreditation" />;
  if (error || !a) return <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} />;

  const v = VERIFICATION[a.verification_status];
  const location = clinic?.locations.find((l) => l.id === a.clinic_location_id);

  const download = async (documentId: string) => {
    setDownloading(documentId);
    setDownloadError(null);
    try {
      const { data, error: body, response } = await api.GET('/admin/hmo-reviews/accreditations/{id}/documents/{documentId}/file', { params: { path: { id, documentId } }, parseAs: 'blob' });
      if (!response.ok) throw new ApiError(response.status, body as never);
      saveDocument(data as unknown as Blob, documentId);
    } catch (e) {
      setDownloadError(e);
    } finally {
      setDownloading(null);
    }
  };

  return (
    <>
      <p><Link href="/hmo-reviews">← HMO reviews</Link></p>
      <PageHeader title={`${a.hmo.name} accreditation`} description={clinic ? `${clinic.name}${location ? ` · ${location.name}` : ''}` : undefined} actions={<Badge tone={v?.tone}>{v?.label ?? a.verification_status}</Badge>} />
      {outcome ? <Notice tone={outcome.tone}>{outcome.text}</Notice> : null}
      {clinicError ? <StateMessage state="error" message={`The clinic could not be read, so this cannot be verified yet. ${hmoMessage(clinicError)}`} onRetry={reloadClinic} /> : null}
      <Card title="Submitted details">
        <dl className="details">
          <dt>Reference</dt><dd>{a.accreditation_reference ?? '—'}</dd>
          <dt>Dates</dt><dd>From {a.effective_from}{a.effective_until ? ` to ${a.effective_until}` : ''}</dd>
        </dl>
      </Card>
      <Card title="Documents">
        {downloadError ? <Notice tone="error">{hmoMessage(downloadError)}</Notice> : null}
        {a.documents.length === 0 ? <p className="muted">No documents yet. Verifying needs at least one clean document.</p> : (
          <ul className="settings-list">
            {a.documents.map((d, i) => (
              <li key={d.id}>
                <span>{DOCUMENT_TYPES[d.document_type] ?? d.document_type} <Badge tone={SCAN[d.scan_status]?.tone}>{SCAN[d.scan_status]?.label ?? d.scan_status}</Badge></span>
                {d.scan_status === 'CLEAN' ? <Button variant="secondary" loading={downloading === d.id} onClick={() => void download(d.id)} aria-label={`Download document ${i + 1}`}>Download</Button> : null}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ReviewActions id={a.id} subject={`${a.hmo.name} accreditation`} canVerify={a.verification_status === 'PENDING' && Boolean(clinic) && !clinicError} canReject={a.verification_status === 'PENDING' || a.verification_status === 'VERIFIED'} reload={reload}
        onDone={(verdict) => { setOutcome({ tone: 'success', text: verdict === 'verify' ? 'The accreditation was verified.' : 'The accreditation was rejected.' }); reload(); }}
        send={async (verdict, note, key) => {
          const request = { params: { path: { id: a.id } }, headers: { 'Idempotency-Key': key } };
          return unwrap(verdict === 'verify'
            ? await api.POST('/admin/hmo-reviews/accreditations/{id}/verify', { ...request, body: { note } })
            : await api.POST('/admin/hmo-reviews/accreditations/{id}/reject', { ...request, body: { note: note ?? '' } }));
        }} />
      {a.history && a.history.length > 0 ? (
        <Card title="History">
          <ol className="history">
            {a.history.map((h, i) => (
              <li key={i}>
                <p>{VERIFICATION[h.to]?.label ?? h.to} · {formatDateTime(h.occurred_at)}</p>
                {h.reason ? <p className="muted">{h.reason}</p> : null}
              </li>
            ))}
          </ol>
        </Card>
      ) : null}
    </>
  );
}
