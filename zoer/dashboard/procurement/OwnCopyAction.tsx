import { useRef, useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { fileSize } from '../file-size';
import { plainError } from '../error-text';
import { hasNativeHost } from '../bridge';
import { useCapabilities } from '../capabilities';
import { addOwnCopy } from './own-copy';

/**
 * "1. Download from BC Bid ↗ · 2. Add the file you downloaded" for one file over Zoer's 150 MiB download limit: the
 * person downloads it themselves and adds it here, which completes that failed attachment (`documentId`) in place.
 * Used on the notice's Documents tab, Operations › Documents and Files › Not saved.
 */
export function OwnCopyAction({ recordId, documentId, name, url, onSaved, onDone }: { recordId: string; documentId: string; name: string; url: string;
  /** The file is saved; the row usually disappears on refresh, so the parent says so. */ onSaved?(name: string): void; onDone?(): void }) {
  const { collection } = useCapabilities();
  const picker = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false), [progress, setProgress] = useState<{ sent: number; total: number }>();
  const [error, setError] = useState('');
  if (!collection) return null;
  if (!hasNativeHost()) return <small className="rw-muted">Adding your own copy is available in the native Procurement workspace.</small>;
  const add = async (file: File | undefined) => {
    if (!file || uploading) return;
    setUploading(true); setProgress(undefined); setError('');
    try { await addOwnCopy(recordId, { documentId, name }, file, (sent, total) => setProgress({ sent, total })); onSaved?.(name); }
    catch (e) { setError(plainError((e as Error).message)); }
    finally { setUploading(false); setProgress(undefined); onDone?.(); }
  };
  return <div className="pc-own-copy">
    <input ref={picker} type="file" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void add(file); }} />
    <div className="procurement-actions">
      <a className="procurement-link" href={url} target="_blank" rel="noreferrer">1. Download from BC Bid ↗</a>
      <Btn size="sm" variant="secondary" disabled={uploading} onClick={() => picker.current?.click()}>
        {uploading ? progress?.total ? `Uploading ${fileSize(progress.sent)} of ${fileSize(progress.total)}…` : 'Uploading…' : '2. Add the file you downloaded'}
      </Btn>
    </div>
    {error && <p role="alert" className="pc-wrap">{error}</p>}
  </div>;
}
