import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { host, hasNativeHost } from './bridge';
import { useCapabilities } from './capabilities';
import { usePluginQuery } from './navigation';
import { fileSize } from './file-size';
import { count, plural } from './format';
import { plainError } from './error-text';
import { shortDate } from './procurement/deadline';
import { addOwnCopy } from './procurement/own-copy';
import { openPublisherDownload } from './procurement/publisher-downloads';
import { publisherLink } from './procurement/publisher-links';
import { NoticeView } from './procurement/NoticeView';
import { REASON_FILTERS, REASON_TEXT, publisherTask, readManualFiles, readPublisherNotices, setManualFile, signInOrigin, type ManualFile, type PublisherNotice, type PublisherPage } from './procurement/manual-downloads';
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

function BcBidWork({ onOpen }: { onOpen(recordId: string): void }) {
  const client = useQueryClient();
  const [filter, setFilter] = usePluginQuery('reason', 'mine'), [scope, setScope] = usePluginQuery('scope', 'open'), [search, setSearch] = usePluginQuery('search');
  const [page, setPage] = useState(0), [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(''), [progress, setProgress] = useState<{ sent: number; total: number }>();
  const [error, setError] = useState(''), [message, setMessage] = useState('');
  const picker = useRef<HTMLInputElement>(null), target = useRef<ManualFile>();
  const input = { scope: scope === 'all' ? 'all' as const : 'open' as const, filter, search, offset: page * PAGE, limit: PAGE };
  const list = useQuery({ queryKey: ['procurement', 'manual-files', input], queryFn: () => readManualFiles(input), refetchInterval: 30_000, placeholderData: previous => previous });
  const files = list.data?.files ?? [], counts = list.data?.counts;
  const selected = files.find(file => fileKey(file) === current) ?? files[0];
  const refresh = () => client.invalidateQueries({ queryKey: ['procurement'] });
  const next = (after: ManualFile) => { const index = files.findIndex(file => fileKey(file) === fileKey(after)); setCurrent(files[index + 1] ? fileKey(files[index + 1]) : ''); };
  const run = async (file: ManualFile, label: string, operation: () => Promise<void>) => {
    setBusy(`${label}:${fileKey(file)}`); setError(''); setMessage('');
    try { await operation(); } catch (e) { setError(plainError((e as Error).message)); } finally { setBusy(''); setProgress(undefined); void refresh(); }
  };
  // Opening a file takes it over first, so the automatic download does not fetch the same file meanwhile.
  const openFile = (file: ManualFile) => {
    window.open(file.url, '_blank', 'noopener,noreferrer');
    if (file.reason !== 'manual') void run(file, 'take', async () => { await setManualFile(file.recordId, file.url, true); });
  };
  const handBack = (file: ManualFile) => run(file, 'back', async () => { await setManualFile(file.recordId, file.url, false); setMessage(`${file.name} is back in Zoer’s automatic download.`); });
  const choose = (file: ManualFile) => { target.current = file; picker.current?.click(); };
  const add = (chosen: File | undefined) => {
    const file = target.current;
    if (!chosen || !file) return;
    void run(file, 'add', async () => {
      const documentId = file.documentId && file.reason === 'manual' ? file.documentId : (await setManualFile(file.recordId, file.url, true)).documentId;
      if (!documentId) throw Error('Zoer could not take this file over. Refresh the list.');
      await addOwnCopy(file.recordId, { documentId, name: file.name }, chosen, (sent, total) => setProgress({ sent, total }));
      setMessage(`${file.name} is saved from your copy.`);
      next(file);
    });
  };
  const native = hasNativeHost();
  const total = list.data?.total ?? 0;
  return <>
    {native && <input ref={picker} type="file" hidden onChange={event => { const chosen = event.currentTarget.files?.[0]; event.currentTarget.value = ''; add(chosen); }} />}
    <div className="manual-filters" role="group" aria-label="Show files">
      {REASON_FILTERS.map(item => {
        const n = counts ? item.reasons.reduce((sum, reason) => sum + (counts[reason] ?? 0), 0) : null;
        return <button key={item.id} type="button" className="manual-filter" aria-pressed={filter === item.id} title={item.hint} onClick={() => { setFilter(item.id); setPage(0); setCurrent(''); }}>
          <span>{item.label}</span><strong>{n === null ? '…' : count(n)}</strong>
        </button>;
      })}
    </div>
    <div className="research-toolbar">
      <label className="research-label research-grow"><span className="sr-only">Search files</span><input maxLength={250} aria-label="Search files" placeholder="Search by file name, bid number or title" value={search} onChange={e => { setSearch(e.target.value); setPage(0); }} /></label>
      <label className="research-check"><input type="checkbox" checked={scope === 'all'} onChange={e => { setScope(e.target.checked ? 'all' : ''); setPage(0); }} />Include closed opportunities</label>
    </div>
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
        <li><Btn size="sm" variant="primary" disabled={!native || !!busy} onClick={() => choose(selected)}>
          {busy === `add:${fileKey(selected)}` ? progress?.total ? `Uploading ${fileSize(progress.sent)} of ${fileSize(progress.total)}…` : 'Uploading…' : '2. Add the file you saved'}
        </Btn></li>
        <li className="manual-step-more">
          <Btn size="sm" variant="ghost" onClick={() => next(selected)}>Next file</Btn>
          {selected.reason === 'manual' && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => void handBack(selected)}>Hand back to Zoer</Btn>}
          <Btn size="sm" variant="ghost" onClick={() => onOpen(selected.recordId)}>Open notice</Btn>
        </li>
      </ol>
    </article>}
    <p className="pc-files-header"><strong>{list.data ? `${plural(total, 'file')}${search ? ` matching “${search}”` : ''}` : 'Loading files…'}</strong>{list.isFetching && list.data ? ' · refreshing' : ''}</p>
    {list.error ? <p role="alert">{(list.error as Error).message}</p> : !files.length && list.data ? <p className="research-note">No files here. {filter === 'mine' ? 'Open a file from another list to take it over.' : ''}</p> :
      <div className="research-file-list doc-file-list">{files.map(file => <article key={fileKey(file)} data-current={selected && fileKey(file) === fileKey(selected) || undefined}>
        <button type="button" className="research-file-info manual-pick" onClick={() => setCurrent(fileKey(file))}>
          <strong className="pc-wrap">{file.name}</strong>
          <span className="research-note pc-wrap">{file.title} · {closingText(file)}</span>
        </button>
        <span className="doc-chip" data-tone={file.reason === 'manual' ? 'warn' : file.reason === 'neverTried' ? undefined : 'bad'}>{REASON_TEXT[file.reason]}</span>
      </article>)}</div>}
    <div className="research-toolbar research-pager"><Btn size="sm" variant="ghost" disabled={!page} onClick={() => setPage(page - 1)}>Previous</Btn><span>{total ? `${count(page * PAGE + 1)}–${count(Math.min(total, page * PAGE + PAGE))} of ${count(total)}` : ''}</span><Btn size="sm" variant="ghost" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>Next</Btn></div>
  </>;
}

function PublisherWork({ onOpen }: { onOpen(recordId: string): void }) {
  const client = useQueryClient();
  const [closed, setClosed] = useState(false), [site, setSite] = useState(''), [shown, setShown] = useState(25);
  const [error, setError] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState('');
  const picker = useRef<HTMLInputElement>(null), target = useRef<{ notice: PublisherNotice; page: PublisherPage; file?: PublisherPage['files'][number] }>();
  const data = useQuery({ queryKey: ['procurement', 'manual-publishers'], queryFn: () => readPublisherNotices(), staleTime: 60_000 });
  const notices = (data.data ?? []).filter(notice => (closed || notice.open) && (!site || notice.pages.some(page => page.label === site)));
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
    await openPublisherDownload(notice.id, link);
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
        const saved = await host('catalog.files.put', { file: chosen, recordId: item.notice.id, name: `${item.page.label} - ${chosen.name}` });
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
    <p className="research-note">BC Bid notices that send suppliers to a bids&amp;tenders or Bonfire page. Their files need a supplier sign-in: sign in yourself, or let the AI use your saved account (it never sees the password and tells you if the account needs more setup on that site).</p>
    <div className="research-toolbar">
      <label className="research-check"><input type="checkbox" checked={closed} onChange={e => setClosed(e.target.checked)} />Include closed opportunities</label>
      {(['', 'bids&tenders', 'Bonfire'] as const).map(value => <Btn key={value || 'all'} size="sm" variant={site === value ? 'secondary' : 'ghost'} aria-pressed={site === value} onClick={() => setSite(value)}>{value || 'All sites'}</Btn>)}
    </div>
    {error && <p role="alert" className="pc-wrap">{error}</p>}{message && <p role="status">{message}</p>}
    <p className="pc-files-header"><strong>{data.data ? `${plural(totals.notices, 'opportunity', 'opportunities')} · ${plural(totals.files, 'listed file')} not saved` : data.error ? '' : 'Reading publisher pages…'}</strong></p>
    {data.error && <p role="alert">{(data.error as Error).message}</p>}
    <div className="manual-publishers">{notices.slice(0, shown).map(notice => <article key={notice.id} className="doc-card manual-publisher">
      <div className="manual-step-head">
        <button type="button" className="procurement-link pc-wrap" onClick={() => onOpen(notice.id)}><strong>{notice.title}</strong></button>
        <span className="research-note">{notice.number ? `${notice.number} · ` : ''}{notice.closing ? `Closes ${shortDate(notice.closing).text}` : 'No closing date'}</span>
      </div>
      {notice.pages.map(page => <div key={page.url} className="manual-publisher-page">
        <div className="manual-step-head">
          <a className="procurement-link pc-wrap" href={page.url} target="_blank" rel="noreferrer">{page.label} {page.kind === 'notice' ? 'notice' : 'portal'} ↗</a>
          {page.message && <span className="research-note pc-wrap">{page.message}</span>}
        </div>
        {page.files.length > 0 && <ul className="manual-publisher-files">{page.files.map(file => <li key={file.url}>
          <span className="pc-wrap">{file.name}</span>
          {file.saved ? <span className="doc-chip" data-tone="good">Saved</span>
            : native && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => choose(notice, page, file)}>{busy === `add:${page.url}` && target.current?.file === file ? 'Uploading…' : 'Add the file you saved'}</Btn>}
        </li>)}</ul>}
        {page.kind === 'portal' && <p className="research-note">Only the buyer’s portal is linked: find this bid there by its number or title.</p>}
        <div className="procurement-actions">
          <Btn size="sm" variant="secondary" disabled={!!busy} onClick={() => void askAi(notice, page)}>Ask the AI to get these files</Btn>
          <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => void signIn(notice, page)}>Sign in and save files yourself</Btn>
          {native && (!page.files.length || !page.recordId) && <Btn size="sm" variant="ghost" disabled={!!busy} onClick={() => choose(notice, page)}>Add a file you saved</Btn>}
        </div>
      </div>)}
    </article>)}</div>
    {notices.length > shown && <Btn size="sm" variant="ghost" onClick={() => setShown(shown + 25)}>Show {Math.min(25, notices.length - shown)} more</Btn>}
  </>;
}
