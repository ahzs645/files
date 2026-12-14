import { useState } from 'react';
import { Btn } from '@zoer/plugin-ui/controls';
import { fileSize } from '../file-size';
import { useCapabilities } from '../capabilities';
import { useDocumentBrowsers } from '../use-document-browsers';
import { plainError } from '../error-text';
import { downloadNoticeFiles } from './publisher-downloads';
import { OwnCopyAction } from './OwnCopyAction';
import { noticeFileRows, STATE_TEXT } from './notice-files';
import type { LinkState } from './status-data';
import { StaleFilesNote, useCollectionHealth } from './CollectionHealth';
import { amendmentsMayBeMissing } from './collection-health';

/**
 * Which of a notice's files are missing and why ("11 of 35 files saved" used to stop there): never tried, failed with
 * its reason, or waiting for a browser check. BC Bid notices can fetch the missing ones from here. `folded` shows it as
 * a collapsed section (the Documents tab, below the viewer) whose one-line summary carries the count.
 */
export function NoticeFiles({ id, source, attachments, documents, checkPublishers, onRefresh, folded = false, detailUrl }: { id: string; source: string; attachments: unknown; documents: any[]; checkPublishers?: boolean; onRefresh(): void; folded?: boolean; /** BC Bid's public page, linked when saved files may miss newer amendments. */ detailUrl?: string | null }) {
  const { collection } = useCapabilities();
  // BC Bid only: while discovery is stale or stopped, "all saved" covers the links saved at the last capture.
  const health = useCollectionHealth(false), behind = collection && source === 'bc-bid' && amendmentsMayBeMissing(health);
  const { downloadBlocked: browserBusy } = useDocumentBrowsers();
  const [all, setAll] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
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
  const heading = `${saved} of ${rows.length} currently linked files saved`;
  const body = <>
    {behind && <StaleFilesNote processUrl={detailUrl} />}
    {earlier > 0 && <p className="rw-muted">{earlier} more saved file{earlier === 1 ? ' comes' : 's come'} from links this notice no longer lists (for example replaced addenda); {earlier === 1 ? 'it is' : 'they are'} kept.</p>}
    {!missing.length ? <p className="rw-muted">Every linked file is saved.</p> : <>
      <ul className="pc-notice-file-list">{shown.map(row => <li key={row.url} data-state={row.state}>
        <div><a href={row.url} target="_blank" rel="noreferrer" className="pc-wrap">{row.name} ↗</a>{row.size !== undefined && <small> · {fileSize(row.size)}</small>}</div>
        <small className="pc-wrap"><span className="pc-status" data-tone={row.state === 'never' ? undefined : 'warn'}>{STATE_TEXT[row.state as Exclude<LinkState, 'saved'>]}</span>{row.reason ? ` ${row.reason}` : ''}</small>
        {row.tooLarge && row.documentId && <OwnCopyAction recordId={id} documentId={row.documentId} name={row.name} url={row.url}
          onSaved={name => setMessage(`${name} is saved from your copy.`)} onDone={onRefresh} />}
      </li>)}</ul>
      {missing.length > shown.length && <Btn size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {missing.length} missing files</Btn>}
      {collection && source === 'bc-bid' && <div className="procurement-actions"><Btn size="sm" variant="secondary" disabled={busy || browserBusy} onClick={() => void fetchMissing()}>{busy ? 'Downloading…' : `Get ${missing.length === 1 ? 'the missing file' : `the ${missing.length} missing files`}`}</Btn>{browserBusy && !busy && <span className="rw-muted">Wait for the running browser work to finish.</span>}</div>}
      {error && <p role="alert" className="pc-wrap">{error}</p>}{message && <p role="status">{message}</p>}
    </>}
  </>;
  if (folded) return <details className="pc-fold" data-fold="linked-files">
    <summary data-zoer-disclosure="">Linked files · {missing.length ? `${missing.length} not saved` : `all ${rows.length} saved`}{behind ? ' · as of the last capture; newer amendments unknown' : ''}</summary>
    <section className="pc-card pc-notice-files" aria-label="Attachment files"><header><h3>{heading}</h3></header>{body}</section>
  </details>;
  return <section className="pc-card pc-notice-files" aria-label="Attachment files">
    <header><h3>{heading}</h3></header>{body}
  </section>;
}
