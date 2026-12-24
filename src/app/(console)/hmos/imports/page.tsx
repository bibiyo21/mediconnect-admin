'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { HMO_TABS, Tabs, useHmoWrite, WriteForm } from '@/components/hmo';
import { Badge, Card, Notice, PageHeader, Pagination, StateMessage, TextField, Results } from '@/components/ui';
import { api, fieldError, unwrap } from '@/lib/api';
import { hmoMessage, IMPORT_STATUS, type ImportBatch } from '@/lib/hmos';
import { useLoad } from '@/lib/useLoad';

type Meta = { page: number; last_page: number; total: number };

export default function Imports() {
  const [page, setPage] = useState(1);
  const { data, error, loading, stale, reload } = useLoad(async () => {
    const result = await api.GET('/admin/hmos/imports', { params: { query: { page, per_page: 25 } } });
    return { rows: unwrap(result) as ImportBatch[], meta: (result.data as { meta?: Meta } | undefined)?.meta };
  }, [page]);

  return (
    <>
      <PageHeader title="Register import" description="Upload the official register as a CSV file. Nothing changes until you review it and apply it." />
      <Tabs label="HMO sections" items={HMO_TABS} />
      <Upload onStaged={reload} />
      {loading && !data ? <StateMessage state="loading" message="Loading imports" /> : null}
      {error ? <StateMessage state="error" message={hmoMessage(error)} onRetry={reload} /> : null}
      <Results stale={stale}>
        {!error && data && data.rows.length === 0 ? <StateMessage state="empty" message="No file has been imported yet." /> : null}
        {!error && data && data.rows.length > 0 ? (
          <Card title="Imports">
            <ul className="settings-list">
              {data.rows.map((b) => (
                <li key={b.id}>
                  <Link href={`/hmos/imports/${b.id}`}>Published {b.publication_date}</Link>
                  <Badge tone={IMPORT_STATUS[b.status]?.tone}>{IMPORT_STATUS[b.status]?.label ?? b.status}</Badge>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </Results>
      {!error && data?.meta && (data.rows.length > 0 || page > 1) ? <Pagination page={data.meta.page} lastPage={data.meta.last_page} total={data.meta.total} onPage={setPage} busy={stale} /> : null}
    </>
  );
}

function Upload({ onStaged }: { onStaged: () => void }) {
  const router = useRouter();
  const write = useHmoWrite();
  const [file, setFile] = useState<File | null>(null);
  const [date, setDate] = useState('');
  const [missing, setMissing] = useState(false);
  const [existing, setExisting] = useState<string | null>(null);

  const submit = () => {
    setExisting(null);
    if (!file || !date) return setMissing(true);
    setMissing(false);
    const body = new FormData();
    body.set('file', file);
    body.set('publication_date', date);
    // The server has no Idempotency-Key here: it recognises the same file and answers 200 with the import it already has, so sending again is safe.
    void write.send('import-upload', body, async (_key, data) => {
      const result = await api.POST('/admin/hmos/imports', { body: data as never, bodySerializer: (b) => b as unknown as FormData });
      return { batch: unwrap(result) as ImportBatch, created: result.response.status === 201 };
    }, {
      onDone: ({ batch, created }) => {
        if (created) return router.push(`/hmos/imports/${batch.id}`);
        setExisting(batch.id);
        onStaged();
      },
    });
  };

  return (
    <Card title="Upload a register">
      {existing ? <Notice>This file was already uploaded. <Link href={`/hmos/imports/${existing}`}>Open that import</Link></Notice> : null}
      <WriteForm write={write} label="Upload a register" submitLabel="Upload and compare" onSubmit={submit}>
        <p className="muted">UTF-8 CSV with the columns legal_name, trade_name and certificate_of_authority_no. Up to 512 KB and 1000 rows.</p>
        <div className="filters">
          <TextField label="CSV file" type="file" accept=".csv,text/csv" required onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            error={fieldError(write.error, 'file') ?? (missing && !file ? 'Choose a CSV file.' : undefined)} />
          <TextField label="Publication date" hint="As the register states it." type="date" value={date} required onChange={(e) => setDate(e.target.value)}
            error={fieldError(write.error, 'publication_date') ?? (missing && !date ? 'Enter the publication date.' : undefined)} />
        </div>
      </WriteForm>
    </Card>
  );
}
