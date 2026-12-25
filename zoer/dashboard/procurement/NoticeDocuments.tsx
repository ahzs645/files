import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Archive, Download, FileText, FileWarning, RefreshCw } from 'lucide-react';
import { Btn } from '@zoer/plugin-ui/controls';
import * as Controls from '@zoer/plugin-ui/controls';
import { host } from '../bridge';
import { useCapabilities } from '../capabilities';
import { downloadDocumentBundle, sizeText } from '../document-bundle';
import { fileSize } from '../file-size';
import { count, plural } from '../format';
import { useDocumentBrowsers } from '../use-document-browsers';
import { hasUsableText, textStateDetail } from './ai';
import { safeSourceUrl } from './catalog';
import { citedPage, quoteIndex } from './cited-page';
import { sourceName, sql } from './display';
import { groupIdenticalFiles } from './identical-files';
import { NoText } from './NoText';
import { STATE_TEXT, noticeFileRows } from './notice-files';
import { downloadNoticeFiles, openPublisherDownload } from './publisher-downloads';
import type { PublisherLink } from './publisher-links';
import type { LinkState } from './status-data';

/** A document passage to open: an empty quote opens the file itself. */
export type Cite = { documentId: string; quote: string };

const isPdf = (doc: any) => doc?.status === 'downloaded' && (/pdf/i.test(doc.media_type ?? '') || /\.pdf$/i.test(doc.name ?? ''));
// Word, RTF, OpenDocument and PowerPoint files, which a host with an Office converter shows as PDF.
const isOffice = (doc: any) => doc?.status === 'downloaded' && !isPdf(doc) && (/\.(docx?|docm|dotx?|rtf|odt|pptx?|odp)$/i.test(doc.name ?? '') ||
  /^(application\/(msword|rtf|vnd\.openxmlformats-officedocument\.(wordprocessingml|presentationml)\.|vnd\.ms-word\.|vnd\.ms-powerpoint|vnd\.oasis\.opendocument\.(text|presentation))|text\/rtf)/i.test(doc.media_type ?? ''));

// Zoer 2026-09-26+ draws PDF pages itself; older hosts and the sandboxed build fall back to the browser viewer.
const HostPdfPreview = (Controls as Record<string, unknown>).PdfPreview as (ComponentType<{ url: string; label: string; className?: string; onError?(error: Error): void; page?: number; highlight?: string }> & { opensAtPage?: boolean; findsPassage?: boolean; officeRenditions?: boolean }) | undefined;
// Zoer 2026-12-05+ opens host PDF previews at a cited page and marks the passage there.
const pdfOpensAtCitation = !!HostPdfPreview?.opensAtPage;
// Zoer with Office renditions converts Word-family files to PDF (`catalog.preview` with `rendition: 'pdf'`) and finds a
// cited passage's page in the PDF itself; `catalog.renditions` says whether its converter is configured.
const hostOfficeRenditions = !!HostPdfPreview?.officeRenditions && !!HostPdfPreview.findsPassage;
const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

/**
 * The notice's files: a clickable list (saved files, failed downloads and linked files not saved yet) beside the viewer
 * when there is room, above it otherwise. Choosing a missing file says why it is missing and where to get it.
 */
export function NoticeDocuments({ id, source, documents, attachments, cite, hasBcBidFiles, hasPublisherLinks, publisherDownload, onRefresh, onShowMissing }: { id: string; source: string; documents: any[]; attachments: unknown; cite?: Cite; hasBcBidFiles: boolean; hasPublisherLinks: boolean; publisherDownload?: PublisherLink; onRefresh(): void; onShowMissing(): void }) {
  const { downloadBlocked: browserBusy } = useDocumentBrowsers();
  const readable = documents.filter(hasUsableText), saved = documents.filter(doc => doc.status === 'downloaded');
  const [selected, setSelected] = useState<string>(cite?.documentId ?? readable[0]?.id ?? saved[0]?.id ?? documents[0]?.id ?? '');
  const renditions = useQuery({ queryKey: ['procurement-office-renditions'], enabled: hostOfficeRenditions && documents.some(isOffice), staleTime: 5 * 60_000, retry: false,
    queryFn: async () => (await host('catalog.renditions')) as { pdf?: { configured?: boolean; reason?: string } } });
  const officePdf = renditions.data?.pdf?.configured === true;
  const hasPdfView = (doc: any) => isPdf(doc) || officePdf && isOffice(doc);
  const initialMode = (doc: any) => hasPdfView(doc) && (HostPdfPreview || !coarse()) ? 'pdf' : 'text';
  // A citation opens the PDF at its page when the host can; otherwise the extracted text, where the quote is highlighted.
  const citeMode = (c: Cite) => { const doc = documents.find(item => item.id === c.documentId); return c.quote && !(pdfOpensAtCitation && isPdf(doc) || officePdf && isOffice(doc)) ? 'text' : initialMode(doc); };
  const [mode, setMode] = useState<'pdf' | 'text'>(cite ? citeMode(cite) : initialMode(documents.find(item => item.id === selected)));
  // Why a PDF view fell back to text (e.g. the converter couldn't read a Word file); cleared on the next file.
  const [fallback, setFallback] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState('');
  const { collection, writes } = useCapabilities();
  // The same bytes listed under two names are one file: list it once and name the other listing.
  const files = useMemo(() => groupIdenticalFiles(documents), [documents]);
  // Linked files with no saved or failed copy yet (never tried, or waiting for a browser check).
  const missing = useMemo(() => missingLinkedFiles(attachments, documents), [attachments, documents]);
  const missingRow = missing.find(row => row.key === selected);
  useEffect(() => { if (cite) { setSelected(files.shownFor.get(cite.documentId) ?? cite.documentId); setMode(citeMode(cite)); setFallback(''); } }, [cite]);
  // The converter status arrives after the first render: open a Word file (or its citation) as PDF once it does.
  useEffect(() => { if (officePdf) setMode(cite ? citeMode(cite) : initialMode(documents.find(item => item.id === (files.shownFor.get(selected) ?? selected)))); }, [officePdf]);
  const doc = documents.find(item => item.id === (files.shownFor.get(selected) ?? selected));
  // A quote cited from either listing of the same file is shown on the listed one.
  const citedQuote = cite && doc && (files.shownFor.get(cite.documentId) ?? cite.documentId) === doc.id ? cite.quote : '';
  const choose = (value: string) => { setSelected(value); setMode(initialMode(documents.find(item => item.id === value))); setFallback(''); };
  const downloadAll = async () => {
    setBusy(true); setError(''); setMessage('');
    try { const bundle = await downloadDocumentBundle(host, [id], { scope: 'one notice' }); setMessage(`Downloaded ${bundle.name}: ${plural(bundle.documents, 'file')} (${sizeText(bundle.bytes)}) with the notice as CSV.`); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const getAttachments = async () => {
    setBusy(true); setError(''); setMessage('');
    try {
      if (publisherDownload) {
        await openPublisherDownload(id, publisherDownload);
        return;
      }
      const publisherError = await downloadNoticeFiles(id, { publishers: hasPublisherLinks, bcBid: hasBcBidFiles || !hasPublisherLinks });
      if (publisherError) setError(publisherError.message);
      else setMessage(hasPublisherLinks ? 'File check finished. See Publisher notices for the results.' : 'BC Bid download finished.');
    } catch (e) { setError((e as Error).message); }
    finally { if (!publisherDownload) onRefresh(); setBusy(false); }
  };
  if (!documents.length) return <div className="pc-notice-section"><div className="pc-card pc-card-empty"><header><h3>{missing.length ? `No documents saved · ${plural(missing.length, 'linked file')} not saved yet` : 'No documents saved'}</h3></header>
    {!collection ? null : source === 'bc-bid' ? <><p>Download this notice’s attachments to read them here and include them in AI reviews.</p><Btn size="sm" disabled={busy || (browserBusy && (hasBcBidFiles || !hasPublisherLinks))} onClick={() => void getAttachments()}>{busy ? 'Downloading…' : 'Get attachments'}</Btn></> : <p>Document download is only available for BC Bid notices. Open the notice on {sourceName(source)} to read its files.</p>}
    {error && <p role="alert">{error}</p>}
{message && <p role="status">{message}</p>}</div></div>;
  const detail = (item: any) => item.status === 'downloaded' ? `${fileSize(item.bytes)}${textStateDetail(item)}${files.alsoListedAs.get(item.id)?.length ? ` · also listed as ${files.alsoListedAs.get(item.id)!.join(', ')}` : ''}` : 'Couldn’t download this file';
  const listed = files.shown.length + missing.length;
  return <div className="pc-docs" data-list={listed > 1 || undefined}>
    {listed > 1 && <nav className="pc-doc-list" aria-label={`Files · ${count(listed)}`}>
      <ul>{files.shown.map(item => <li key={item.id}><button type="button" aria-current={!missingRow && item.id === (files.shownFor.get(selected) ?? selected) || undefined} data-state={item.status === 'downloaded' ? undefined : 'failed'} onClick={() => choose(item.id)}>
          {item.status === 'downloaded' ? <FileText aria-hidden="true" className="h-4 w-4" /> : <FileWarning aria-hidden="true" className="h-4 w-4" />}
          <span><span className="pc-doc-list-name">{item.name}</span><small>{detail(item)}</small></span></button></li>)}
        {missing.map(row => <li key={row.key}><button type="button" aria-current={row.key === selected || undefined} data-state="missing" onClick={() => { setSelected(row.key); setFallback(''); }}>
          <FileWarning aria-hidden="true" className="h-4 w-4" /><span><span className="pc-doc-list-name">{row.name}</span><small>{row.stateText}</small></span></button></li>)}</ul>
    </nav>}
    <div className="pc-doc-main">
    <div className="pc-doc-bar">
      <span className="pc-doc-name">{missingRow ? <FileWarning aria-hidden="true" className="h-4 w-4" /> : <FileText aria-hidden="true" className="h-4 w-4" />}<span>{missingRow?.name ?? doc?.name}</span></span>
      {!missingRow && doc && hasPdfView(doc) && <span className="pc-preview-modes" role="group" aria-label="Preview as"><button type="button" aria-pressed={mode === 'pdf'} onClick={() => setMode('pdf')}>PDF</button><button type="button" aria-pressed={mode === 'text'} onClick={() => setMode('text')}>Text</button></span>}
      <span className="pc-doc-tools">
        {!missingRow && doc?.status === 'downloaded' && <Btn size="sm" variant="ghost" aria-label={`Download ${doc.name}`} tooltip="Download" icon={<Download aria-hidden="true" className="h-4 w-4" />} onClick={() => void host('catalog.download', { id: doc.id, name: doc.name }).catch(e => setError(e.message))}><span className="sr-only">Download</span></Btn>}
        {writes && saved.length > 1 && <Btn size="sm" variant="ghost" aria-label={`Download all ${count(saved.length)} documents as one zip`} tooltip="Download all documents (zip)" disabled={busy} icon={<Archive aria-hidden="true" className="h-4 w-4" />} onClick={() => void downloadAll()}><span className="sr-only">Download all documents</span></Btn>}
        {collection && source === 'bc-bid' && <Btn size="sm" variant="ghost" aria-label="Get attachments again" tooltip="Get attachments again" disabled={busy || (!publisherDownload && browserBusy)} icon={<RefreshCw aria-hidden="true" className={`h-4 w-4${busy ? ' animate-spin' : ''}`} />} onClick={() => void getAttachments()}><span className="sr-only">Get attachments again</span></Btn>}
      </span>
    </div>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status" className="pc-card-meta">{message}</p>}
    {fallback && mode === 'text' && <p role="status" className="pc-card-meta">{fallback}</p>}
    {missingRow ? <div className="pc-doc-failed"><FileWarning aria-hidden="true" className="h-5 w-5" /><div>
        <p><strong>{missingRow.name}</strong> is linked from the notice but isn’t saved here.</p>
        <p className="pc-card-meta">{missingRow.stateText}{missingRow.reason ? ` · ${missingRow.reason}` : ''}</p>
        <p className="pc-doc-failed-actions">{safeSourceUrl(missingRow.url) && <a className="procurement-link" href={safeSourceUrl(missingRow.url)!} target="_blank" rel="noopener noreferrer">Open the original ↗</a>}
          <button type="button" className="pc-link-btn" onClick={onShowMissing}>Show missing files</button></p>
      </div></div>
      : doc && (doc.status !== 'downloaded'
      ? <div className="pc-doc-failed"><FileWarning aria-hidden="true" className="h-5 w-5" /><div><p><strong>{doc.name}</strong> couldn’t be read.</p><p className="pc-card-meta">{doc.error || 'The download failed.'}</p>{doc.url && safeSourceUrl(doc.url) && <a className="procurement-link" href={safeSourceUrl(doc.url)!} target="_blank" rel="noopener noreferrer">Open the original ↗</a>}</div></div>
      : mode === 'pdf' && hasPdfView(doc) ? <PdfPreview doc={doc} quote={citedQuote} rendition={!isPdf(doc)} onFallback={reason => { setMode('text'); setFallback(reason ?? ''); }} /> : <TextPreview doc={doc} quote={citedQuote} />)}
    </div>
  </div>;
}

/** Linked attachments with no saved or failed copy: listed with the files so every linked file can be found. */
function missingLinkedFiles(attachments: unknown, documents: any[]) {
  return noticeFileRows(attachments, documents).filter(row => row.state !== 'saved' && !documents.some(doc => doc.url === row.url))
    .map(row => ({ key: `missing:${row.url}`, url: row.url, name: row.name, reason: row.reason, stateText: STATE_TEXT[row.state as Exclude<LinkState, 'saved'>] ?? 'Not saved' }));
}

/** `rendition`: a Word-family file the host converts to PDF; the host finds the cited passage's page itself. */
function PdfPreview({ doc, quote, rendition = false, onFallback }: { doc: any; quote: string; rendition?: boolean; onFallback(reason?: string): void }) {
  const [url, setUrl] = useState(''), [error, setError] = useState('');
  const located = !!quote && pdfOpensAtCitation && !rendition;
  const text = useQuery({ queryKey: ['catalog', 'procurement-document-text', doc.id], enabled: located, queryFn: async () => String((await sql('SELECT text FROM documents WHERE id=?', [doc.id]))[0]?.text ?? '') });
  const page = located && text.data != null ? citedPage(text.data, quote) : null;
  useEffect(() => {
    let live = true; setUrl(''); setError('');
    host('catalog.preview', rendition ? { id: doc.id, rendition: 'pdf' } : { id: doc.id }).then(result => { if (live) setUrl(result.url); })
      .catch(e => { if (live) { const reason = rendition ? `No PDF view: ${(e as Error).message} Showing the extracted text instead.` : 'PDF preview needs a newer version of Zoer. Showing the extracted text instead.'; setError(reason); onFallback(reason); } });
    return () => { live = false; };
  }, [doc.id, rendition]);
  if (error) return <p role="status">{error}</p>;
  if (!url) return <p role="status" className="pc-preview-loading">{rendition ? 'Converting to PDF…' : 'Loading preview…'}</p>;
  if (HostPdfPreview) return <>
    {located && !text.isPending && <p role="status" className="pc-card-meta">{page ? `Cited passage on page ${page}, highlighted where the PDF's text matches. Switch to Text to see the exact quote.` : 'The cited passage wasn’t found in this file’s text, so its page is unknown. Switch to Text to search the extracted text.'}</p>}
    <HostPdfPreview url={url} label={`Preview of ${doc.name}`} className="pc-doc-view" onError={() => onFallback()} page={page ?? undefined} highlight={rendition ? quote || undefined : page ? quote : undefined} />
  </>;
  // Older hosts: the browser's viewer, with its toolbar hidden where supported.
  return <iframe className="pc-doc-view pc-pdf" title={`Preview of ${doc.name}`} src={`${url}#toolbar=0&navpanes=0&view=FitH`} />;
}

function TextPreview({ doc, quote }: { doc: any; quote: string }) {
  const text = useQuery({ queryKey: ['catalog', 'procurement-document-text', doc.id], queryFn: async () => String((await sql('SELECT text FROM documents WHERE id=?', [doc.id]))[0]?.text ?? '') });
  const mark = useRef<HTMLElement>(null);
  const parts = useMemo(() => {
    const value = text.data ?? '', found = quoteIndex(value, quote);
    if (!found) return [value];
    const { index, length } = found;
    return [value.slice(0, index), value.slice(index, index + length), value.slice(index + length)];
  }, [text.data, quote]);
  const box = useRef<HTMLDivElement>(null);
  // Scroll only the text box, so the page and its toolbar stay put.
  useEffect(() => { const el = mark.current, container = box.current; if (el && container) container.scrollTop = el.offsetTop - container.clientHeight / 3; }, [parts]);
  if (text.isPending) return <p role="status" className="pc-preview-loading">Loading text…</p>;
  if (text.error) return <p role="alert">{text.error.message}</p>;
  if (!text.data) return <NoText doc={doc} />;
  return <div className="pc-text pc-doc-view" ref={box}>{quote && parts.length === 1 && <p role="status" className="pc-card-meta">The quoted passage wasn’t found verbatim in this version.</p>}<pre>{parts[0]}{parts.length > 1 && <mark ref={mark}>{parts[1]}</mark>}{parts[2]}</pre></div>;
}
