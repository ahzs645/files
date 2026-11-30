import { host, subscribeHost } from '../bridge';

/** Zoer's chunked upload limit (`ZOER_PLUGIN_UPLOAD_MAX_BYTES` default); the host has the final say. */
export const OWN_COPY_MAX_BYTES = 1024 * 1024 * 1024;
const FULL_CHECK_BYTES = 50 * 1024 * 1024;

const extension = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1]?.toLowerCase() ?? '';

/** Why this file cannot be the attachment's own copy, or '' (pure, for tests). */
export function ownCopyProblem(attachment: string, file: { name: string; size: number }) {
  if (!file.size) return 'The chosen file is empty. Download it again from BC Bid.';
  if (file.size > OWN_COPY_MAX_BYTES) return 'Zoer accepts files up to 1 GiB. This file is larger, so keep it on BC Bid.';
  const expected = extension(attachment);
  if (expected && extension(file.name) !== expected) return `Choose the BC Bid file “${attachment}” (a .${expected} file), not “${file.name}”.`;
  return '';
}

async function sha256(file: Blob) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Saves a file a person downloaded from BC Bid themselves as this notice's failed attachment (`documentId`): Zoer
 * completes that row in place, so the file counts as saved and leaves the download queue. Files above 32 MiB go in
 * 8 MiB chunks, each checked by Zoer against its SHA-256; files up to 50 MiB are also hashed here and compared whole.
 */
export async function addOwnCopy(recordId: string, attachment: { documentId: string; name: string }, file: File, onProgress?: (sent: number, total: number) => void) {
  const problem = ownCopyProblem(attachment.name, file);
  if (problem) throw Error(problem);
  const stop = subscribeHost((event, result) => {
    if (event === 'files.upload.progress' && result?.key === attachment.documentId) onProgress?.(Number(result.sent) || 0, Number(result.total) || file.size);
  });
  try {
    const saved = await host('catalog.files.put', { file, recordId, documentId: attachment.documentId, name: file.name, mediaType: file.type || undefined, progressKey: attachment.documentId });
    if (saved?.id !== attachment.documentId) throw Error('Zoer saved the file as a separate upload, not as this attachment. Update Zoer, then delete that upload from Files.');
    if (saved.bytes !== file.size || !/^[a-f0-9]{64}$/.test(saved.sha256 ?? '')) throw Error('The upload receipt did not match the chosen file. Refresh before retrying.');
    if (file.size <= FULL_CHECK_BYTES && saved.sha256 !== await sha256(file)) throw Error('The saved file did not match the chosen file. Refresh before retrying.');
    return saved as { id: string; bytes: number; sha256: string };
  } finally { stop(); }
}
