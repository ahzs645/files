import { useEffect, useRef, useState } from 'react';
import { Button } from '../../apps/dashboard/src/components/ui/Button';
import { BatchProgress } from './BatchProgress';
import { useCatalogState } from './BatchHistory';
import { BulkDocuments } from './BulkDocuments';
import { PortalDownloadStatus } from './PortalDownloadStatus';
import { RecordPicker } from './RecordPicker';
import { host } from './bridge';
import { BUNDLE_MAX_NOTICES, downloadDocumentBundle, sizeText } from './document-bundle';
import { usePluginQuery } from './navigation';
import { Hint } from './host-ui';
import { Btn } from '@zoer/plugin-ui/controls';
import { PublisherWork } from './ManualDownloads';
import { DocumentStats, TooLargeFiles } from './DocumentInventory';
import { NoticeView } from './procurement/NoticeView';
import { useCapabilities } from './capabilities';
import { useDocumentBrowsers } from './use-document-browsers';
import { activeDownloadBatch, assertDocumentBrowserIdle, runScopeKey } from './document-run';
import { refreshAfterChange, useWorkspace } from './backend';
import { splitDocumentBatches } from './document-processing';
import { DocumentProcessing } from './DocumentProcessing';
import { plural } from './format';
import './runs-page.css';
import './documents.css';

/**
 * Operations › Documents, one page: the summary cards once (files saved, their text, failed downloads), Download missing
 * files (what the download is doing now, how much is saved, what is missing and why), Text extraction (one cell per
 * state with its own next step; its history is under Operations › Runs), and "Download files for specific opportunities"
 * (the record picker, folded away by default).
 */
export function Documents() {
  const { downloadBlocked: browserBusy } = useDocumentBrowsers();
  const { model } = useWorkspace();
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<Set<string>>(new Set());
  const [supplier, setSupplier] = usePluginQuery('supplier');
  const publisher = supplier === 'bidsandtenders' ? 'bids&tenders' : supplier === 'bonfire' ? 'Bonfire' : undefined;
  const [recordId, setRecordId] = usePluginQuery('record');
  // `?focus=extraction` (old Processing links, the Text pending tile) scrolls to Text extraction.
  const [focus, setFocus] = usePluginQuery('focus'), page = useRef<HTMLElement>(null);
  const toExtraction = () => page.current?.querySelector('[aria-label="Text extraction"]')?.scrollIntoView?.({ block: 'start' });
  useEffect(() => {
    if (focus !== 'extraction') return;
    // The panels above it fill in as their counts load (and the shell starts a new page at the top), so settle a few times
    // until the user scrolls or clicks.
    const timers = [0, 300, 1000, 2500].map(delay => setTimeout(toExtraction, delay)), events = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
    const stop = () => { timers.forEach(clearTimeout); events.forEach(name => window.removeEventListener(name, stop, true)); };
    events.forEach(name => window.addEventListener(name, stop, { capture: true, passive: true }));
    return stop;
  }, [focus]);
  const [state, refresh] = useCatalogState(setError);
  // Downloads and text extraction are separate runs: neither one's progress or controls include the other's.
  const { downloads, processing } = splitDocumentBatches(state.batches);
  const actionByRun = new Map(model?.workflowRuns?.map(run => [run.id, run.actionId]));
  const portalDownloads = downloads.filter(batch => runScopeKey(batch, actionByRun.get(batch.id)) === 'portals');
  const portalIds = new Set(portalDownloads.map(batch => batch.id));
  const bcBidDownloads = downloads.filter(batch => !portalIds.has(batch.id));
  const downloadRunning = bcBidDownloads.some(batch => batch.status === 'running');
  const download = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      await assertDocumentBrowserIdle(host);
      await host('action', { actionId: 'documents.download', input: { recordIds: [...selection], force: false } });
      setMessage(`Download started for ${plural(selection.size, 'opportunity', 'opportunities')}.`);
      // The run list decides what can be stopped; reload it with the batch list.
      await Promise.all([refresh(), refreshAfterChange()]);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const bundle = async () => {
    setBusy(true); setError(''); setMessage('');
    try { const result = await downloadDocumentBundle(host, [...selection], { scope: 'selected opportunities' }); setMessage(`Downloaded ${result.name}: ${plural(result.documents, 'file')} (${sizeText(result.bytes)}).`); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const { collection } = useCapabilities();
  const canDownload = !busy && !browserBusy && selection.size > 0;
  const progress = (batches: typeof downloads) => <BatchProgress fileOnly batches={batches} tasks={state.tasks} onSkip={collection && state.fileTransferControls ? async (taskId,transferId) => {
    await host('catalog.skipDownload',{taskId,transferId});
    await refresh();
  } : undefined} />;
  return <section ref={page} className="research doc-page">
    {/* Operations › Documents is named by the section's view tabs (Shell); the page itself has no heading. */}
    <DocumentStats onShowPending={() => { if (focus === 'extraction') toExtraction(); else setFocus('extraction'); }} />
    <TooLargeFiles onDetails={setRecordId} />
    {(error || state.loadError) && <p role="alert">{error || state.loadError}</p>}{message && <p role="status">{message}</p>}
    {collection && <PortalDownloadStatus latestTransfer={portalDownloads[0]} progress={progress(portalDownloads)} />}
    {collection && <BulkDocuments running={downloadRunning} activeBatch={activeDownloadBatch(bcBidDownloads, model?.workflowRuns)} onStarted={refresh} downloads={bcBidDownloads} progress={progress(bcBidDownloads)} />}
    {collection && <section className="doc-card" aria-label="Supplier downloads">
      <div className="doc-card-head"><div><h2>Supplier downloads</h2><p className="research-note">Get documents and addenda with your saved supplier account.</p></div>
        <div className="procurement-actions" role="group" aria-label="Choose a publisher">
          {(['bidsandtenders', 'bonfire'] as const).map(site => <Btn size="sm" key={site} variant={supplier === site ? 'primary' : 'secondary'} aria-expanded={supplier === site} onClick={() => setSupplier(supplier === site ? '' : site)}>{site === 'bonfire' ? 'Bonfire' : 'bids&tenders'}</Btn>)}
        </div>
      </div>
      {publisher && <PublisherWork key={publisher} provider={publisher} onOpen={setRecordId} />}
    </section>}
    <DocumentProcessing supported={!!state.deferredExtraction} collection={collection} batches={processing} tasks={state.tasks} onChanged={refresh} onError={setError} />
    {collection && <details className="zoer-history doc-picker doc-card">
      <summary data-zoer-disclosure=""><span><h2>Download files for specific opportunities</h2><span className="research-note">Pick opportunities to download now, or save their files as one zip.</span></span></summary>
      <RecordPicker selection={selection} setSelection={setSelection} onDetails={setRecordId} more={[{ label: 'Open database viewer', onClick: () => void host('catalog.open') }]}
        actions={<><Button variant={canDownload ? 'primary' : 'ghost'} disabled={!canDownload} onClick={() => void download()}>Download selected</Button><Hint action content="Saved files of the selected opportunities and a CSV, as one zip"><Button variant="ghost" disabled={busy || !selection.size || selection.size > BUNDLE_MAX_NOTICES} onClick={() => void bundle()}>Save files as zip</Button></Hint></>} />
    </details>}
    {recordId && <NoticeView id={recordId} layout="dialog" initialTab="documents" onClose={() => setRecordId('')} />}
  </section>;
}
