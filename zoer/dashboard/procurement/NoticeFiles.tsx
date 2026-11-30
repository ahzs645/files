import { useRef, useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { fileSize } from '../file-size';
import { useCapabilities } from '../capabilities';
import { useDocumentBrowsers } from '../use-document-browsers';
import { plainError } from '../error-text';
import { downloadNoticeFiles } from './publisher-downloads';
import { hasNativeHost } from '../bridge';
import { addOwnCopy } from './own-copy';
import { noticeFileRows, STATE_TEXT } from './notice-files';
import type { LinkState } from './status-data';

/**
 * Which of a notice's files are missing and why ("11 of 35 files saved" used to stop there): never tried, failed with
 * its reason, or waiting for a browser check. BC Bid notices can fetch the missing ones from here.
 */
export function NoticeFiles({ id, source, attachments, documents, checkPublishers, onRefresh }: { id: string; source: string; attachments: unknown; documents: any[]; checkPublishers?: boolean; onRefresh(): void }) {
  const { collection } = useCapabilities();
  const { downloadBlocked: browserBusy } = useDocumentBrowsers();
  const [all, setAll] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  // Adding a person's own copy of a file over Zoer's download limit: the row being filled and its upload progress.
  const picker = useRef<HTMLInputElement>(null), [target, setTarget] = useState<{ documentId: string; name: string }>();
  const [uploading, setUploading] = useState(''), [progress, setProgress] = useState<{ sent: number; total: number }>();
  const rows = noticeFileRows(attachments, documents);
  if (!rows.length) return null;
  const missing = rows.filter(row => row.state !== 'saved'), saved = rows.length - missing.length;
  // Files saved from links the notice no longer lists (replaced addenda, earlier captures) are kept but not counted here.
  const linked = new Set(rows.map(row => row.url)), earlier = documents.filter(doc => doc.status === 'downloaded' && !linked.has(doc.url)).length;
  const shown = all ? missing : missing.slice(0, 8);
  const fetchMissing = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      const publisherError = await downloadNoticeFiles(id, { publishers: !!checkPublishers, bcBid: true });
      setMessage(checkPublishers ? 'BC Bid download finished. See Publisher notices for separate publisher files.' : 'BC Bid download finished.');
      if (publisherError) setError(plainError(publisherError.message));
    } catch (e) { setError(plainError((e as Error).message)); }
    finally { onRefresh(); setBusy(false); }
  };
  const ownCopies = collection && hasNativeHost();
  const addCopy = async (file: File | undefined) => {
    const attachment = target;
    if (!file || !attachment || uploading) return;
    setUploading(attachment.documentId); setProgress(undefined); setError(''); setMessage('');
    try {
      await addOwnCopy(id, attachment, file, (sent, total) => setProgress({ sent, total }));
      setMessage(`${attachment.name} is saved from your copy.`);
    } catch (e) { setError(plainError((e as Error).message)); }
    finally { setUploading(''); setProgress(undefined); onRefresh(); }
  };
  return <section className="pc-card pc-notice-files" aria-label="Attachment files">
    {ownCopies && <input ref={picker} type="file" hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void addCopy(file); }} />}
    <header><h3>{saved} of {rows.length} currently linked files saved</h3></header>
    {earlier > 0 && <p className="rw-muted">{earlier} more saved file{earlier === 1 ? ' comes' : 's come'} from links this notice no longer lists (for example replaced addenda); {earlier === 1 ? 'it is' : 'they are'} kept.</p>}
    {!missing.length ? <p className="rw-muted">Every linked file is saved.</p> : <>
      <ul className="pc-notice-file-list">{shown.map(row => <li key={row.url} data-state={row.state}>
        <div><a href={row.url} target="_blank" rel="noreferrer" className="pc-wrap">{row.name} ↗</a>{row.size !== undefined && <small> · {fileSize(row.size)}</small>}</div>
        <small className="pc-wrap"><span className="pc-status" data-tone={row.state === 'never' ? undefined : 'warn'}>{STATE_TEXT[row.state as Exclude<LinkState, 'saved'>]}</span>{row.reason ? ` ${row.reason}` : ''}</small>
        {row.tooLarge && row.documentId && (ownCopies ? <div className="procurement-actions">
          <a className="procurement-link" href={row.url} target="_blank" rel="noreferrer">1. Download from BC Bid ↗</a>
          <Btn size="sm" variant="secondary" disabled={!!uploading} onClick={() => { setTarget({ documentId: row.documentId!, name: row.name }); picker.current?.click(); }}>
            {uploading === row.documentId ? progress && progress.total ? `Uploading ${fileSize(progress.sent)} of ${fileSize(progress.total)}…` : 'Uploading…' : '2. Add the file you downloaded'}
          </Btn>
        </div> : <small className="rw-muted">Adding your own copy is available in the native Procurement workspace.</small>)}
      </li>)}</ul>
      {missing.length > shown.length && <Btn size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {missing.length} missing files</Btn>}
      {collection && source === 'bc-bid' && <div className="procurement-actions"><Btn size="sm" variant="secondary" disabled={busy || browserBusy} onClick={() => void fetchMissing()}>{busy ? 'Downloading…' : `Get ${missing.length === 1 ? 'the missing file' : `the ${missing.length} missing files`}`}</Btn>{browserBusy && !busy && <span className="rw-muted">Wait for the running browser work to finish.</span>}</div>}
      {error && <p role="alert" className="pc-wrap">{error}</p>}{message && <p role="status">{message}</p>}
    </>}
  </section>;
}
