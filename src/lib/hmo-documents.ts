import type { Tone } from './hmos';

export const DOCUMENT_TYPES: Record<string, string> = { ACCREDITATION_LETTER: 'Accreditation letter', AGREEMENT: 'Agreement', OTHER: 'Other' };

export const SCAN: Record<string, { label: string; tone: Tone }> = {
  PENDING_SCAN: { label: 'Being scanned', tone: 'warning' },
  CLEAN: { label: 'Scanned, clean', tone: 'success' },
  QUARANTINED: { label: 'Blocked: malware found', tone: 'error' },
  SCAN_FAILED: { label: 'Scan failed', tone: 'error' },
};

const EXTENSIONS: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };

/** Saves a reviewed document. It is never opened inside the console. */
export function saveDocument(blob: Blob, documentId: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `accreditation-${documentId}.${EXTENSIONS[blob.type] ?? 'bin'}`;
  link.click();
  // Released later: some browsers cancel the download when the address goes away right after the click.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
