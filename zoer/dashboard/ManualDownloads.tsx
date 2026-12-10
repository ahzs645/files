import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { Select } from '@zoer/plugin-ui/database';
import { host, hasNativeHost } from './bridge';
import { useCapabilities } from './capabilities';
import { usePluginQuery } from './navigation';
import { fileSize } from './file-size';
import { count, plural } from './format';
import { plainError } from './error-text';
import { shortDate } from './procurement/deadline';
import { addOwnCopy, OWN_COPY_MAX_BYTES } from './procurement/own-copy';
import { openPublisherDownload } from './procurement/publisher-downloads';
import { publisherLink } from './procurement/publisher-links';
import { NoticeView } from './procurement/NoticeView';
import { candidatesFor, extensionOf, fileChecksum, fileSearchTerm, matchBatch, type BatchMatch, type Chosen, type MatchState } from './procurement/batch-match';
import { FAILURE_OPTIONS, REASON_FILTERS, REASON_TEXT, downloadFileTask, downloadQueueTask, isFailureFilter, publisherTask, readManualFiles, readPublisherNotices, setManualFile, signInOrigin, type ManualFile, type PublisherNotice, type PublisherPage } from './procurement/manual-downloads';
import './documents.css';

const PAGE = 50;
const fileKey = (file: Pick<ManualFile, 'recordId' | 'url'>) => `${file.recordId}\u0000${file.url}`;
const closingText = (file: ManualFile) => file.closing ? `Closes ${shortDate(file.closing).text}` : 'No closing date';

/**
 * Operations › Manual downloads: the files Zoer could not save by itself, as one list a person works through
 * (open it on BC Bid, save it, add it here, next), and the bids&tenders and Bonfire pages BC Bid notices point to,
 * each with its files and a sign-in (by you, or by the AI with your saved account).
 */
export function ManualDownloads() {
  const { collection } = useCapabilities();
  const [view, setView] = usePluginQuery('list', 'bcbid');
  const [recordId, setRecordId] = usePluginQuery('record');
  if (!collection) return <p className="research-note">Manual downloads need the collection permission for this workspace.</p>;
  return <section className="research doc-page manual-downloads">
    <div className="doc-card-head"><div>
      <h2>Manual downloads</h2>
      <p className="research-note">Files Zoer could not get by itself. Open each one on its site, save it to your computer, then add it here. A file you take over is left alone by the automatic download until you add it or hand it back.</p>
    </div></div>
    <div className="research-toolbar" role="group" aria-label="Manual downloads lists">
      <Btn size="sm" variant={view !== 'publishers' ? 'primary' : 'ghost'} aria-pressed={view !== 'publishers'} onClick={() => setView('')}>BC Bid files</Btn>
      <Btn size="sm" variant={view === 'publishers' ? 'primary' : 'ghost'} aria-pressed={view === 'publishers'} onClick={() => setView('publishers')}>bids&amp;tenders and Bonfire</Btn>
    </div>
    {view === 'publishers' ? <PublisherWork onOpen={setRecordId} /> : <BcBidWork onOpen={setRecordId} />}
    {recordId && <NoticeView id={recordId} layout="dialog" initialTab="documents" onClose={() => setRecordId('')} />}
  </section>;
}

const OPENED_KEY = 'procurement.manual-downloads.opened';
const readOpened = () => { try { return new Set<string>(JSON.parse(sessionStorage.getItem(OPENED_KEY) ?? '[]')); } catch { return new Set<string>(); } };
const saveOpened = (opened: Set<string>) => { try { sessionStorage.setItem(OPENED_KEY, JSON.stringify([...opened].slice(-500))); } catch { /* per-tab convenience only */ } };

function BcBidWork({ onOpen }: { onOpen(recordId: string): void }) {
  const client = useQueryClient();
  const [chosen, setFilter] = usePluginQuery('reason'), [scope, setScope] = usePluginQuery('scope', 'open'), [search, setSearch] = usePluginQuery('search');
  // With no bucket in the address, the page opens on the first one holding files rather than an empty "Taken over by you".
  const [fallback, setFallback] = useState('mine'), filter = chosen || fallback;
  // The file being worked on stays pinned while lists refresh: taking it over moves it to another filter, and the
  // card must never switch to a different file under the person's cursor (an upload once landed on the next row).
  const [page, setPage] = useState(0), [pinned, setPinned] = useState<ManualFile>();
  const [opened, setOpened] = useState(readOpened);
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [message, setMessage] = useState('');
  const [requestToCopy, setRequestToCopy] = useState('');
  const copyChatRequest = async (request: string) => {
    setRequestToCopy(''); setMessage('');
    try {
      await navigator.clipboard.writeText(request);
      setMessage('Request copied. Paste it into a Zoer CLI chat.');
    } catch {
      setRequestToCopy(request);
    }
  };
  const [batch, setBatch] = useState<{ files: File[]; preferred?: ManualFile }>();
  const picker = useRef<HTMLInputElement>(null), many = useRef<HTMLInputElement>(null);
  const input = { scope: scope === 'all' ? 'all' as const : 'open' as const, filter, search, offset: page * PAGE, limit: PAGE };
  const list = useQuery({ queryKey: ['procurement', 'manual-files', input], queryFn: () => readManualFiles(input), refetchInterval: 30_000 });
  const chooseReason = (reason: string) => {
    setPinned(undefined); setPage(0); setRequestToCopy(''); setFilter(reason);
  };
  const files = list.data?.files ?? [], counts = list.data?.counts;
  useEffect(() => {
    if (chosen || !counts) return;
    const size = (item: typeof REASON_FILTERS[number]) => item.reasons.reduce((sum, reason) => sum + (counts[reason] ?? 0), 0);
    const current = REASON_FILTERS.find(item => item.id === fallback);
    if (current && size(current) > 0) return;
    const first = REASON_FILTERS.find(item => size(item) > 0);
    if (first && first.id !== fallback) setFallback(first.id);
  }, [chosen, counts, fallback]);
  const selected = pinned ? files.find(file => fileKey(file) === fileKey(pinned)) ?? pinned : files[0];
  const refresh = () => client.invalidateQueries({ queryKey: ['procurement'] });
  const run = async (label: string, operation: () => Promise<void>) => {
    setBusy(label); setError(''); setMessage('');
    try { await operation(); } catch (e) { setError(plainError((e as Error).message)); } finally { setBusy(''); void refresh(); }
  };
  const markOpened = (file: ManualFile) => { const next = new Set(opened).add(fileKey(file)); setOpened(next); saveOpened(next); };
  // Opening a file takes it over first, so the automatic download does not fetch the same file meanwhile.
  const openFile = (file: ManualFile) => {
    window.open(file.url, '_blank', 'noopener,noreferrer');
    setPinned({ ...file }); markOpened(file);
    if (file.reason !== 'manual') void run('take', async () => {
      const { documentId } = await setManualFile(file.recordId, file.url, true);
      setPinned({ ...file, reason: 'manual', documentId });
    });
  };
  // One click opens one file (browsers allow one new tab per click); the next click opens the next one.
  const nextToOpen = files.find(file => !opened.has(fileKey(file)) && file.reason !== 'tooLarge');
  const handBack = (file: ManualFile) => run('back', async () => { await setManualFile(file.recordId, file.url, false); setPinned(undefined); setMessage(`${file.name} is back in Zoer’s automatic download.`); });
  const skipTo = (after: ManualFile) => { const index = files.findIndex(file => fileKey(file) === fileKey(after)); setPinned(files[index + 1] ?? files.find(file => fileKey(file) !== fileKey(after))); };
  const native = hasNativeHost();
  const total = list.data?.total ?? 0;
  const pick = (chosen: FileList | null, preferred?: ManualFile) => {
    const files = Array.from(chosen ?? []);
    if (files.length) setBatch(current => current ?? { files, preferred });
  };
  return <>
    {native && <>
      <input ref={picker} type="file" hidden onChange={event => { pick(event.currentTarget.files, pinned); event.currentTarget.value = ''; }} />
      <input ref={many} type="file" multiple hidden onChange={event => { pick(event.currentTarget.files); event.currentTarget.value = ''; }} />
    </>}
    <div className="manual-filters" role="group" aria-label="Show files">
      {REASON_FILTERS.map(item => {
        const n = counts ? item.reasons.reduce((sum, reason) => sum + (counts[reason] ?? 0), 0) : null;
        return <button key={item.id} type="button" className="manual-filter" aria-pressed={item.id === 'failed' ? isFailureFilter(filter) : filter === item.id} title={item.hint} onClick={() => chooseReason(item.id)}>
          <span>{item.label}</span><strong>{n === null ? '…' : count(n)}</strong>
        </button>;
      })}
    </div>
    <div className="manual-fast doc-card" onDragOver={event => { if (native) event.preventDefault(); }} onDrop={event => { if (!native) return; event.preventDefault(); pick(event.dataTransfer.files); }}>
      <div>
        <strong>Download a batch, then add them together</strong>
        <p className="research-note">Each click opens the next file in this list on BC Bid and takes it over. Then add everything you downloaded at once (or drop the files here): Zoer matches each to its missing file by name, skips files it already has, and shows what it found before anything is saved.</p>
      </div>
      <div className="procurement-actions">
        <Btn size="sm" variant="secondary" disabled={!nextToOpen} onClick={() => nextToOpen && openFile(nextToOpen)}>{nextToOpen ? `Open next on BC Bid ↗` : 'Every file here is opened'}</Btn>
        <Btn size="sm" variant="primary" disabled={!native || !!batch} onClick={() => many.current?.click()}>Add files you downloaded…</Btn>
        <span className="research-note">{opened.size ? `${count(opened.size)} opened in this tab` : ''}</span>
      </div>
    </div>
    {batch && <BatchAdd files={batch.files} preferred={batch.preferred} onClose={() => { setBatch(undefined); void refresh(); }} />}
    <div className="research-toolbar">
      <label className="research-label research-grow"><span className="sr-only">Search files</span><input maxLength={250} aria-label="Search files" placeholder="Search by file name, bid number or title" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
      {isFailureFilter(filter) && <label className="research-label">Failure reason
        <Select aria-label="Failure reason" value={filter} onChange={e => chooseReason(e.target.value)}>
          <option value="failed">All failures</option>
          {FAILURE_OPTIONS.map(({ reason, label }) => <option key={reason} value={reason}>{label}{counts ? ` (${count(counts[reason] ?? 0)})` : ''}</option>)}
        </Select>
      </label>}
      <label className="research-check"><input type="checkbox" checked={scope === 'all'} onChange={e => { setScope(e.target.checked ? 'all' : ''); setPage(0); }} />Include closed opportunities</label>
      <Btn size="sm" variant="ghost" onClick={() => void copyChatRequest(downloadQueueTask(input))}>Copy queue check for chat</Btn>
    </div>
    {requestToCopy && <label className="research-label">Copy this request into a Zoer CLI chat<textarea readOnly rows={4} value={requestToCopy} onFocus={e => e.currentTarget.select()} /></label>}
    {error && <p role="alert" className="pc-wrap">{error}</p>}{message && <p role="status">{message}</p>}
    {!native && <p className="research-note">Adding files is available in the native Procurement workspace.</p>}
    {selected && <article className="manual-current doc-card" aria-label="Current file">
      <div className="manual-step-head">
        <span className="doc-chip" data-tone={selected.reason === 'manual' ? 'warn' : selected.reason === 'neverTried' ? undefined : 'bad'}>{REASON_TEXT[selected.reason]}</span>
        <span className="research-note">{closingText(selected)}{selected.size ? ` · ${fileSize(selected.size)}` : ''}</span>
      </div>
      <h3 className="pc-wrap">{selected.name}</h3>
      <p className="research-note pc-wrap">{selected.title} · {selected.recordId.replace(/^opportunity:/, '')}{selected.error && !['manual', 'tooLarge'].includes(selected.reason) ? ` · ${plainError(selected.error)}` : ''}</p>
      <ol className="manual-steps">
        <li><Btn size="sm" variant="secondary" onClick={() => openFile(selected)}>1. Open on BC Bid ↗</Btn>{selected.noticeUrl && <a className="procurement-link" href={selected.noticeUrl} target="_blank" rel="noreferrer">or the notice page ↗</a>}</li>
        <li><Btn size="sm" variant="primary" disabled={!native || !!busy || !!batch} onClick={() => { setPinned({ ...selected }); picker.current?.click(); }}>2. Add the file you saved</Btn></li>
        <li className="manual-step-more">
          <Btn size="sm" variant="ghost" onClick={() => skipTo(selected)}>Next file</Btn>
          {selected.reason === 'manual' && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => void handBack(selected)}>Hand back to Zoer</Btn>}
          <Btn size="sm" variant="ghost" onClick={() => onOpen(selected.recordId)}>Open notice</Btn>
          <Btn size="sm" variant="ghost" onClick={() => void copyChatRequest(downloadFileTask(selected, 'inspect'))}>Copy file check for chat</Btn>
          <Btn size="sm" variant="ghost" onClick={() => void copyChatRequest(downloadFileTask(selected, 'recover'))}>Copy recovery task for chat</Btn>
        </li>
      </ol>
    </article>}
    <p className="pc-files-header"><strong>{list.data ? `${plural(total, 'file')}${search ? ` matching “${search}”` : ''}` : 'Loading files…'}</strong>{list.isFetching && list.data ? ' · refreshing' : ''}</p>
    {list.error ? <p role="alert">{(list.error as Error).message}</p> : !files.length && list.data ? <p className="research-note">No files here. {filter === 'mine' ? 'Open a file from another list to take it over.' : ''}</p> :
      <div className="research-file-list doc-file-list">{files.map(file => <article key={fileKey(file)} data-current={selected && fileKey(file) === fileKey(selected) || undefined}>
        <button type="button" className="research-file-info manual-pick" onClick={() => setPinned(file)}>
          <strong className="pc-wrap">{file.name}</strong>
          <span className="research-note pc-wrap">{file.title} · {closingText(file)}{opened.has(fileKey(file)) ? ' · opened' : ''}</span>
        </button>
        <span className="doc-chip" data-tone={file.reason === 'manual' ? 'warn' : file.reason === 'neverTried' ? undefined : 'bad'}>{REASON_TEXT[file.reason]}</span>
      </article>)}</div>}
    <div className="research-toolbar research-pager"><Btn size="sm" variant="ghost" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Btn><span>{total ? `${count(page * PAGE + 1)}–${count(Math.min(total, page * PAGE + PAGE))} of ${count(total)}` : ''}</span><Btn size="sm" variant="ghost" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next</Btn></div>
  </>;
}

type BatchRow = BatchMatch & { choice?: string; status?: 'saving' | 'saved' | 'failed' | 'undone'; error?: string; documentId?: string };

/**
 * Adding many downloaded files at once: each is matched by name to a missing file (taken-over files first), files
 * whose bytes Zoer already has and unmatched files are not uploaded, and the person sees and can change every match
 * before saving. A saved file can be undone ("Not this file") if it went to the wrong place.
 */
function BatchAdd({ files, preferred, onClose }: { files: File[]; preferred?: ManualFile; onClose(): void }) {
  const [rows, setRows] = useState<BatchRow[]>(), [error, setError] = useState(''), [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState<{ sent: number; total: number }>();
  // Each picker selection owns its File objects. Name, size and timestamp cannot identify their contents.
  const selectionId = useId();
  const matched = useQuery({ queryKey: ['manual-batch', selectionId], staleTime: Infinity, gcTime: 0, retry: false, queryFn: async (context) => {
    const chosen: Chosen[] = [];
    for (const file of files) {
      chosen.push({ file, sha256: file.size <= OWN_COPY_MAX_BYTES ? await fileChecksum(file, context?.signal) : undefined });
    }
    const pool = new Map<string, ManualFile>();
    if (preferred) pool.set(fileKey(preferred), preferred);
    const collect = async (filter: string, search: string) => {
      let offset = 0;
      while (true) {
        context?.signal.throwIfAborted();
        const page = await readManualFiles({ scope: 'all', filter, search, offset, limit: 200 });
        for (const item of page.files) pool.set(fileKey(item), item);
        offset += page.files.length;
        if (!page.files.length || offset >= page.total) return;
      }
    };
    await collect('mine', '');
    const takenOver = [...pool.values()];
    // A date-free label on a taken-over file must not hide another attachment bearing the exact dated name.
    const searches = new Set(chosen.filter(({ file }) => !candidatesFor(file.name, takenOver, false).length)
      .map(({ file }) => fileSearchTerm(file.name)).filter(Boolean));
    for (const search of searches) await collect('', search);
    const hashes = chosen.flatMap(item => item.sha256 ? [item.sha256] : []);
    const saved = new Map<string, string>();
    for (let index = 0; index < hashes.length; index += 150) {
      const part = hashes.slice(index, index + 150);
      const { rows } = await host('catalog.query', { statement: `SELECT sha256, name FROM documents WHERE status='downloaded' AND sha256 IN (${part.map(() => '?').join(',')})`, parameters: part });
      for (const row of rows) saved.set(row.sha256, row.name);
    }
    // A name that matches nothing can still go to the file being worked on, but only by the person's explicit choice.
    return matchBatch(chosen, [...pool.values()], saved).map(row => row.state === 'unmatched' && preferred && (!extensionOf(row.file.name) || !extensionOf(preferred.name) || extensionOf(row.file.name) === extensionOf(preferred.name))
      ? { ...row, state: 'ambiguous' as const, candidates: [preferred], note: `The name does not match “${preferred.name}”. Choose it only if this is that file.` } : row);
  } });
  const view: BatchRow[] = rows ?? matched.data ?? [];
  const targetOf = (row: BatchRow) => row.target ?? row.candidates.find(item => fileKey(item) === row.choice);
  const ready = view.filter(row => !row.status && targetOf(row) && (row.state === 'matched' || row.state === 'ambiguous'));
  const update = (index: number, patch: Partial<BatchRow>) => setRows(current => (current ?? matched.data ?? []).map((row, at) => at === index ? { ...row, ...patch } : row));
  const save = async () => {
    setSaving(true); setError('');
    let current = [...view];
    for (const [index, row] of current.entries()) {
      const target = targetOf(row);
      if (row.status || !target || !['matched', 'ambiguous'].includes(row.state)) continue;
      current = current.map((item, at) => at === index ? { ...item, status: 'saving' } : item); setRows(current);
      try {
        const documentId = target.reason === 'manual' && target.documentId ? target.documentId : (await setManualFile(target.recordId, target.url, true)).documentId;
        if (!documentId) throw Error('Zoer could not take this file over. Refresh the list.');
        await addOwnCopy(target.recordId, { documentId, name: target.name }, row.file, (sent, total) => setProgress({ sent, total }));
        current = current.map((item, at) => at === index ? { ...item, status: 'saved', documentId } : item);
      } catch (e) { current = current.map((item, at) => at === index ? { ...item, status: 'failed', error: plainError((e as Error).message) } : item); }
      setRows(current); setProgress(undefined);
    }
    setSaving(false);
  };
  const undo = async (index: number, row: BatchRow) => {
    const target = targetOf(row);
    if (!target || !row.documentId) return;
    try { await host('catalog.manualUndo', { recordId: target.recordId, documentId: row.documentId }); update(index, { status: 'undone' }); }
    catch (e) { setError(plainError((e as Error).message)); }
  };
  const label: Record<MatchState, string> = { matched: 'Matched', ambiguous: 'Choose', unmatched: 'Not related', duplicate: 'Already saved', saved: 'Saved', repeat: 'Duplicate skipped' };
  const counts = view.reduce((sum, row) => ({ ...sum, [row.state]: (sum[row.state] ?? 0) + 1 }), {} as Record<string, number>);
  return <section className="doc-card manual-batch" aria-label="Files to add">
    <div className="manual-step-head">
      <strong>{matched.isPending ? `Matching ${plural(files.length, 'file')}…` : `${plural(files.length, 'file')} chosen · ${count(counts.matched ?? 0)} matched${counts.repeat ? ` · ${plural(counts.repeat, 'duplicate')} skipped` : ''}${counts.ambiguous ? ` · ${count(counts.ambiguous)} to choose` : ''}${counts.unmatched ? ` · ${count(counts.unmatched)} not related` : ''}${counts.duplicate ? ` · ${count(counts.duplicate)} already saved` : ''}`}</strong>
      <span className="procurement-actions">
        <Btn size="sm" variant="primary" disabled={saving || !ready.length} onClick={() => void save()}>{saving ? progress?.total ? `Saving… ${fileSize(progress.sent)} of ${fileSize(progress.total)}` : 'Saving…' : `Save ${plural(ready.length, 'matched file')}`}</Btn>
        <Btn size="sm" variant="ghost" disabled={saving} onClick={onClose}>Close</Btn>
      </span>
    </div>
    {(error || matched.error) && <p role="alert" className="pc-wrap">{error || plainError((matched.error as Error).message)}</p>}
    {view.length > 0 && <ul className="manual-batch-list">{view.map((row, index) => {
      const target = targetOf(row);
      return <li key={`${row.file.name}:${index}`} data-state={row.status ?? row.state}>
        <div className="pc-wrap"><strong>{row.file.name}</strong> <span className="research-note">{fileSize(row.file.size)}</span></div>
        <div className="pc-wrap">
          {row.state === 'ambiguous' && !row.status && row.candidates.length > 0 ? <label className="research-label"><span className="sr-only">Notice for {row.file.name}</span>
            <select value={row.choice ?? ''} onChange={event => update(index, { choice: event.target.value })}>
              <option value="">Choose the notice…</option>
              {row.candidates.map(item => <option key={fileKey(item)} value={fileKey(item)}>{item.title} · {item.recordId.replace(/^opportunity:/, '')}{item.reason === 'manual' ? ' (taken over)' : ''}</option>)}
            </select>{row.note && <small className="research-note"> {row.note}</small>}</label>
            : target ? <span>→ {target.name} <span className="research-note">· {target.title} · {target.recordId.replace(/^opportunity:/, '')}</span></span>
            : <span className="research-note">{row.note}</span>}
        </div>
        <div className="manual-batch-state">
          <span className="doc-chip" data-tone={row.status === 'saved' ? 'good' : row.status === 'failed' || row.state === 'unmatched' ? 'bad' : row.state === 'matched' ? undefined : 'warn'}>
            {row.status === 'saved' ? 'Saved' : row.status === 'saving' ? 'Saving…' : row.status === 'failed' ? 'Not saved' : row.status === 'undone' ? 'Undone' : label[row.state]}
          </span>
          {row.status === 'saved' && <Btn size="sm" variant="ghost" onClick={() => void undo(index, row)}>Not this file</Btn>}
        </div>
        {row.status === 'failed' && row.error && <p role="alert" className="pc-wrap">{row.error}</p>}
      </li>;
    })}</ul>}
  </section>;
}

export function PublisherWork({ onOpen, provider }: { onOpen(recordId: string): void; provider?: PublisherPage['label'] }) {
  const client = useQueryClient();
  const [closed, setClosed] = useState(false), [filter, setFilter] = useState(''), [search, setSearch] = useState(''), [shown, setShown] = useState(25);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState('');
  const picker = useRef<HTMLInputElement>(null), target = useRef<{ notice: PublisherNotice; page: PublisherPage; file?: PublisherPage['files'][number] }>(undefined);
  const data = useQuery({ queryKey: ['procurement', 'manual-publishers'], queryFn: () => readPublisherNotices(), staleTime: 60_000 });
  const site = provider ?? filter;
  const term = search.trim().toLowerCase();
  const notices = (data.data ?? []).flatMap(notice => {
    if (!closed && !notice.open) return [];
    const nameMatches = `${notice.title} ${notice.number}`.toLowerCase().includes(term);
    const pages = notice.pages.filter(page => (!site || page.label === site) && (nameMatches || page.buyerNumber?.toLowerCase().includes(term)));
    return pages.length ? [{ ...notice, pages }] : [];
  });
  const totals = { notices: notices.length, files: notices.reduce((sum, notice) => sum + notice.pages.reduce((n, page) => n + page.files.filter(file => !file.saved).length, 0), 0) };
  const act = async (key: string, operation: () => Promise<string | void>) => {
    setBusy(key); setError(''); setMessage('');
    try { const text = await operation(); if (text) setMessage(text); } catch (e) { setError(plainError((e as Error).message)); } finally { setBusy(''); }
  };
  const askAi = (notice: PublisherNotice, page: PublisherPage) => act(`ai:${page.url}`, async () => {
    const result = await host('credentials.delegate', { origin: signInOrigin(page), task: publisherTask(notice, page) });
    if (result?.opened) return 'The chat is ready in Zoer. Send it to start; the AI says if the account needs more setup.';
  });
  const signIn = (notice: PublisherNotice, page: PublisherPage) => act(`in:${page.url}`, async () => {
    const link = publisherLink(page.url);
    if (!link) throw Error('This publisher link is not recognised.');
    await openPublisherDownload(page.recordId ?? notice.id, link);
  });
  const add = (chosen: File | undefined) => {
    const item = target.current;
    if (!chosen || !item) return;
    void act(`add:${item.page.url}`, async () => {
      if (item.file && item.page.recordId) {
        const { documentId } = await setManualFile(item.page.recordId, item.file.url, true);
        if (!documentId) throw Error('Zoer could not take this file over. Refresh the list.');
        await addOwnCopy(item.page.recordId, { documentId, name: item.file.name }, chosen);
      } else {
        const saved = await host('catalog.files.put', { file: chosen, recordId: item.page.recordId ?? item.notice.id, name: `${item.page.label} - ${chosen.name}` });
        if (!saved?.id) throw Error('The upload receipt was missing. Refresh before retrying.');
      }
      await client.invalidateQueries({ queryKey: ['procurement', 'manual-publishers'] });
      return `${item.file?.name ?? chosen.name} is saved to ${item.notice.title}.`;
    });
  };
  const choose = (notice: PublisherNotice, page: PublisherPage, file?: PublisherPage['files'][number]) => { target.current = { notice, page, file }; picker.current?.click(); };
  const native = hasNativeHost();
  return <>
    {native && <input ref={picker} type="file" hidden onChange={event => { const chosen = event.currentTarget.files?.[0]; event.currentTarget.value = ''; add(chosen); }} />}
    <div className="research-toolbar">
      <label className="research-label">Find an opportunity<input type="search" value={search} placeholder="Title or bid number" onChange={event => { setSearch(event.target.value); setShown(25); }} /></label>
      <label className="research-check"><input type="checkbox" checked={closed} onChange={e => { setClosed(e.target.checked); setShown(25); }} />Include closed opportunities</label>
      {!provider && (['', 'bids&tenders', 'Bonfire'] as const).map(value => <Btn key={value || 'all'} size="sm" variant={site === value ? 'secondary' : 'ghost'} aria-pressed={site === value} onClick={() => { setFilter(value); setShown(25); }}>{value || 'All sites'}</Btn>)}
    </div>
    {error && <p role="alert" className="pc-wrap">{error}</p>}{message && <p role="status">{message}</p>}
    <p className="pc-files-header"><strong>{data.data ? `${plural(totals.notices, 'opportunity', 'opportunities')}${totals.files ? ` · ${plural(totals.files, 'listed file')} to download` : ''}` : data.error ? '' : 'Reading publisher pages…'}</strong></p>
    {data.error && <p role="alert">{(data.error as Error).message}</p>}
    <div className="manual-publishers">{notices.slice(0, shown).map(notice => <article key={notice.id} className="doc-card manual-publisher">
      <div className="manual-step-head">
        <button type="button" className="procurement-link pc-wrap" onClick={() => onOpen(notice.id)}><strong>{notice.title}</strong></button>
        <span className="research-note">{notice.number ? `${notice.number} · ` : ''}{notice.closing ? `Closes ${shortDate(notice.closing).text}` : 'No closing date'}</span>
      </div>
      {notice.pages.map(page => <div key={page.url} className="manual-publisher-page">
        <div className="manual-step-head">
          <a className="procurement-link pc-wrap" href={page.url} target="_blank" rel="noreferrer">{page.label} {page.kind === 'notice' ? 'notice' : 'portal'}{page.buyerNumber ? ` · ${page.buyerNumber}` : ''} ↗</a>
          {page.message && <span className="research-note pc-wrap">{page.message}</span>}
        </div>
        {page.files.length > 0 && <ul className="manual-publisher-files">{page.files.map(file => <li key={file.url}>
          <span className="pc-wrap">{file.name}</span>
          {file.saved ? <span className="doc-chip" data-tone="good">Saved</span>
            : native && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => choose(notice, page, file)}>{busy === `add:${page.url}` && target.current?.file === file ? 'Uploading…' : 'Add the file you saved'}</Btn>}
        </li>)}</ul>}
        {!page.files.length && page.kind === 'notice' && <p className="research-note">Open the publisher notice to see its file list.</p>}
        {page.kind === 'portal' && <p className="research-note">Only the buyer’s portal is linked: find this bid there by its number or title.</p>}
        <div className="procurement-actions">
          <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => void askAi(notice, page)}>Ask the AI to get these files</Btn>
          <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => void signIn(notice, page)}>{page.kind === 'notice' ? 'Download with saved account' : 'Open supplier browser'}</Btn>
          {native && (!page.files.length || !page.recordId) && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => choose(notice, page)}>Add a file you saved</Btn>}
        </div>
      </div>)}
    </article>)}</div>
    {notices.length > shown && <Btn size="sm" variant="ghost" onClick={() => setShown(shown + 25)}>Show {Math.min(25, notices.length - shown)} more</Btn>}
  </>;
}
