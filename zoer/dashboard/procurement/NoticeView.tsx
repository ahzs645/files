import {SourceCapture} from '../../../apps/dashboard/src/components/opportunities/SourceCapture';
import { Hint } from '../host-ui';
import { awardDateCell } from '../award-dates';
import { awardMoney } from '../bid-columns';
import { fileSize } from '../file-size';
import { count, plural, when as formatWhen } from '../format';
import { cardDeadline } from '../review-workspace/deadline-text';
import { useEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Download, FileText, FileWarning, Maximize2, Minimize2, RefreshCw, Star, X } from 'lucide-react';
import { Btn, Modal, Select } from '@zoer/plugin-ui/controls';
import * as Controls from '@zoer/plugin-ui/controls';
import { hasNativeHost, host } from '../bridge';
import { setStar } from '../backend';
import { useDocumentBrowsers } from '../use-document-browsers';
import { downloadNoticeFiles, openPublisherDownload, readPublisherReceipt } from './publisher-downloads';
import { downloadDocumentBundle, sizeText } from '../document-bundle';
import { patchPluginQuery, usePluginLocation } from '../navigation';
import { deadlineLabel, safeSourceUrl, sourceId } from './catalog';
import { PURSUIT_STAGES, type PursuitStage } from './state-contract';
import { readProcurementState, runProcurementAction, saveProcurementState } from './state-client';
import { rowStatus, sourceName, sql } from './display';
import { cleanRegionText } from './region';
import { NoticeHideButton } from './Triage';
import { useCapabilities } from '../capabilities';
import { AiResult, LabelChips } from './AiResult';
import { NoticeContacts, PossibleDuplicates, noticeSummary, placeHow, placeText } from './NoticeEnrichment';
import { NoText } from './NoText';
import { CATEGORY_PROMPT, CATEGORY_PROMPT_NAME, ago, buyerValue, coverageText, documentCounts, documentSummary, listedDocumentsText, hasUsableText, askScopeText, textState, textStateDetail, latestEvidence, latestReview, verdictText, verdictTone } from './ai';
import { useReviewWorkspace } from '../review-workspace/actions';
import { label } from '../review-workspace/queries';
import { DecisionHeader } from '../review-workspace/DecisionHeader';
import { RequirementMatrix } from '../review-workspace/RequirementMatrix';
import { NoticeFields } from '../review-workspace/NoticeFields';
import { KeyFacts } from '../review-workspace/KeyFacts';
import { readNoticeFieldValues, uniqueRows } from '../review-workspace/fields-queries';
import { EvidenceInspector } from '../review-workspace/EvidenceInspector';
import { ChangesPanel } from '../review-workspace/ChangesPanel';
import { ReviewActivity } from '../review-workspace/ReviewActivity';
import { LEGACY_TABS, NOTICE_TABS, coverageGaps, headerMoney, noticeKey, readChanges, readExtractionSpans, readExtractions, readFacts, readStageRuns, resolveNoticeTab, scopeText, stageStatus, when, type NoticeTabId } from '../review-workspace/notice-queries';
import './notice.css';
import { NoticeTaxonomy } from './Taxonomy';
import { NoticeHistorical } from './Historical';
import { NoticeFiles } from './NoticeFiles';
import { PublisherNotices } from './PublisherNotices';
import { ParticipationCard } from './ParticipationCard';
import { resolvedPublisherLinks, type PublisherLink } from './publisher-links';
import { citedPage, quoteIndex } from './cited-page';
import { groupIdenticalFiles } from './identical-files';
import { noticeKeyAction } from './notice-keys';
import { STATE_TEXT, noticeFileRows } from './notice-files';
import type { LinkState } from './status-data';

/**
 * Route values: `decision|requirements|evidence|changes|activity|ai`; old `overview`/`documents` still open their tab.
 * The `evidence` tab holds the notice's files, so it reads "Documents · N" (N = saved documents); extracted values are
 * "Extracted facts" (the top-level Evidence page), never this tab.
 */
export type NoticeTab = NoticeTabId | 'overview' | 'documents';
type Cite = { documentId: string; quote: string };
const TAB_NAMES: Record<NoticeTabId, string> = { decision: 'Decision', requirements: 'Requirements', evidence: 'Documents', changes: 'Changes', activity: 'Activity', ai: 'Ask AI' };

/** Previous/next notice in the list the panel was opened from; `position` is 1-based. */
export type NoticeNavigation = { onPrevious?: () => void; onNext?: () => void; position?: { index: number; total: number } };

/**
 * One notice with several distinct truths: AI suggestion, human decision and pursuit stage (Decision), requirement
 * ledger (Requirements), files and source text (Documents), changes, activity, and the earlier Ask AI results.
 * Side panel on wide screens (Expand widens it to an overlay), a sheet otherwise. The tab is route-backed (`tab`)
 * when opened with `?notice=<id>`. With `onPrevious`/`onNext` it steps through its list (also `k`/`j`).
 */
export function NoticeView({ id, layout, onClose, initialTab = 'decision', backLabel = 'Back', onPrevious, onNext, position }: { id: string; layout: 'panel' | 'dialog' | 'page'; onClose(): void; initialTab?: NoticeTab; backLabel?: string } & NoticeNavigation) {
  const client = useQueryClient();
  const detail = useQuery({ queryKey: ['catalog', 'procurement-detail', id], queryFn: () => host('catalog.record', { id }) });
  const state = useQuery({ queryKey: ['catalog', 'procurement-state'], queryFn: readProcurementState });
  const workspace = useReviewWorkspace(), available = !!workspace.data?.available;
  const location = usePluginLocation(), params = new URLSearchParams(location.split('?')[1] ?? ''), routed = params.get('notice') === id;
  const [localTab, setLocalTab] = useState<string>(initialTab), [cite, setCite] = useState<Cite>();
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  // Expand: the side panel widens to an overlay over the list and back. Kept while stepping through notices.
  const [expanded, setExpanded] = useState(false), wide = layout === 'panel' && expanded;
  const { writes, ai } = useCapabilities();
  useEffect(() => { setLocalTab(initialTab); setCite(undefined); setError(''); }, [id]);
  const page = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null);
  useEffect(() => { if (layout === 'page') page.current?.scrollIntoView({ block: 'start' }); else body.current?.scrollTo?.({ top: 0 }); }, [id, layout]);
  // j/k step through the list while focus is not in a text field; Escape leaves the expanded view first.
  const nav = useRef({ id, onPrevious, onNext, expanded });
  nav.current = { id, onPrevious, onNext, expanded };
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      // A dialog opened over the notice (an evidence inspector, a picker) keeps its keys.
      const dialog = event.target instanceof Element ? event.target.closest('dialog,[role=dialog]') : null;
      if (dialog && !dialog.querySelector(`[data-notice="${CSS.escape(nav.current.id)}"]`)) return;
      const action = noticeKeyAction(event, nav.current.expanded);
      if (action === 'collapse') { event.preventDefault(); setExpanded(false); return; }
      const step = action === 'next' ? nav.current.onNext : action === 'previous' ? nav.current.onPrevious : undefined;
      if (step) { event.preventDefault(); step(); }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  }, []);
  // Ask AI shows earlier AI results and runs new ones; a host without AI has neither, so the tab is not offered.
  const requested = resolveNoticeTab(routed ? params.get('tab') ?? initialTab : localTab, available), tab = requested === 'ai' && !ai ? 'decision' : requested;
  const setTab = (next: NoticeTabId) => routed ? patchPluginQuery({ tab: next === 'decision' ? null : next }, 'replace') : setLocalTab(next);
  const close = () => { if (routed && params.get('tab')) patchPluginQuery({ tab: null }, 'replace'); onClose(); };
  const changes = useQuery({ queryKey: noticeKey(id, 'changes'), enabled: available, queryFn: () => readChanges(id) });
  const record = detail.data?.record, data = record?.data ?? {};
  const source = sourceId(data), award = record?.kind === 'award';
  const publisherReceipt = useQuery({
    queryKey: ['catalog', 'publisher-receipt', id],
    queryFn: () => readPublisherReceipt(id).then(receipt => receipt ?? null),
    enabled: !!record && source === 'bc-bid' && !award,
  });
  const publisherLinks = source === 'bc-bid' && !award ? resolvedPublisherLinks(data, publisherReceipt.data) : [];
  const publisherNotices = publisherLinks.filter(link => link.kind === 'notice');
  const hasPublisherLinks = publisherLinks.length > 0;
  const showsPublishers = hasPublisherLinks || !!publisherReceipt.data?.outcomes?.some(item => item.matchReview && item.review);
  const hasBcBidFiles = Array.isArray(data.attachments) && data.attachments.some((file: { url?: string; access?: string }) => file?.url && file.access !== 'login');
  const documents: any[] = detail.data?.documents ?? [], reviews: any[] = detail.data?.reviews ?? [];
  const pursuit = state.data?.pursuits.find(item => item.recordId === id);
  const url = safeSourceUrl(data.detailUrl || data.sourceUrl);
  const refresh = () => client.invalidateQueries({ queryKey: ['catalog'] });
  const act = async (name: string, fn: () => Promise<unknown>) => {
    setBusy(name); setError('');
    try { await fn(); await refresh(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  };
  const setStage = (stage: PursuitStage | '') => act('pursuit', async () => { if (stage) await saveProcurementState({ operation: 'pursuit.upsert', recordId: id, sourceId: source, stage, notes: pursuit?.notes ?? '', expectedVersion: pursuit?.version ?? 0 }); });
  const showCitation = (documentId: string, quote: string) => { setCite({ documentId, quote }); setTab('evidence'); };
  const title = record?.title ?? 'Notice';
  // A link to an ID the catalog doesn't have: say so, without a source line or tabs that have nothing behind them.
  const missing = !!detail.data && !record;
  const pendingChanges = (changes.data ?? []).filter(change => !change.acknowledgedAt).length;
  const tabs = (available ? NOTICE_TABS : LEGACY_TABS).filter(value => ai || value !== 'ai').map(value => [value, value === 'evidence' && documents.length ? `${TAB_NAMES[value]} · ${count(documents.length)}` : value === 'ai' && reviews.length ? `${TAB_NAMES[value]} · ${count(reviews.length)}` : value === 'changes' && pendingChanges ? `${TAB_NAMES[value]} · ${count(pendingChanges)} new` : TAB_NAMES[value]] as const);
  const stepper = (onPrevious || onNext) && <div className="pc-notice-nav" role="group" aria-label="Notices in this list">
    <Btn size="sm" variant="ghost" disabled={!onPrevious} aria-label="Previous notice" tooltip="Previous notice (k)" icon={<ChevronUp aria-hidden="true" className="h-4 w-4" />} onClick={() => onPrevious?.()}><span className="sr-only">Previous</span></Btn>
    <Btn size="sm" variant="ghost" disabled={!onNext} aria-label="Next notice" tooltip="Next notice (j)" icon={<ChevronDown aria-hidden="true" className="h-4 w-4" />} onClick={() => onNext?.()}><span className="sr-only">Next</span></Btn>
    {position && position.total > 0 && <span className="pc-notice-position" aria-live="polite">{count(position.index)} of {count(position.total)}</span>}
  </div>;
  const head = <div className="pc-notice-head">
    <div className="pc-notice-metarow"><p className="pc-notice-meta" hidden={missing}>{sourceName(source)} · {award ? 'Award' : 'Opportunity'}{data.externalId || data.opportunityId ? ` · ${data.externalId || data.opportunityId}` : ''}{url && <> · <a className="procurement-link" href={url} target="_blank" rel="noopener noreferrer">Open on {sourceName(source)} ↗</a></>}</p>
    {layout === 'dialog' && stepper}</div>
    {record && <div className="pc-notice-actions">
      {!writes ? <>{data.starred && <span className="pc-tag">★ Shortlisted</span>}{pursuit && <span className="pc-tag">Pursuit: {pursuit.stage}</span>}</> : <><Btn size="sm" variant="secondary" disabled={!!busy} aria-pressed={!!data.starred} icon={<Star aria-hidden="true" className="h-3.5 w-3.5" fill={data.starred ? 'currentColor' : 'none'} />} onClick={() => void act('star', () => setStar(record.kind, award ? data.importKey : data.sourceKey, !data.starred))}>{busy === 'star' ? 'Saving…' : data.starred ? 'Shortlisted' : 'Shortlist'}</Btn>
      <NoticeHideButton id={id} title={title} />
      <label className="pc-notice-stage"><span className="sr-only">Pursuit stage</span><Select aria-label="Pursuit stage" presentation="dropdown" searchable={false} value={pursuit?.stage ?? ''} disabled={!!busy || state.isPending || !!state.error} onChange={event => void setStage(event.target.value as PursuitStage)}><option value="" disabled>{busy === 'pursuit' ? 'Saving…' : 'Add to pursuits'}</option>{PURSUIT_STAGES.map(stage => <option key={stage} value={stage}>Pursuit: {stage}</option>)}</Select></label></>}
    </div>}
    {!missing && <NoticeTabs id={id} tabs={tabs} tab={tab} onTab={setTab} />}
  </div>;
  const decisionPursuit = state.isPending || state.error ? undefined : pursuit ? { stage: pursuit.stage, version: pursuit.version, notes: pursuit.notes } : null;
  const showDocument = (documentId: string) => { setCite({ documentId, quote: '' }); requestAnimationFrame(() => body.current?.querySelector('.pc-docs')?.scrollIntoView({ block: 'start', behavior: 'smooth' })); };
  const content = <div className="pc-notice-body" ref={body} role="tabpanel" id={`notice-panel-${id}`} aria-labelledby={`notice-tab-${id}-${tab}`}>
    {detail.isPending && <p role="status">Loading notice…</p>}
    {detail.error && <p role="alert">{detail.error.message}</p>}
    {missing && <div className="pc-card pc-card-empty" role="status"><header><h3>Notice not found</h3></header><p>No saved notice has this ID ({id}). It may have been merged into another listing or removed; the link may also be from another Zoer.</p></div>}
    {error && <p role="alert">{error}</p>}
    {record && !award && typeof data.mergedInto === 'string' && data.mergedInto && <p className="pc-replaced" role="note">
      {data.mergeReason === 'bc-bid-version' ? 'BC Bid moved this notice to a new process when it was amended. This earlier process is kept for reference; lists, totals and downloads use the current one.' : 'This row is folded into another saved record of the same notice; lists and totals count that record.'}{' '}
      <button type="button" className="pc-link-btn" onClick={() => patchPluginQuery({ notice: data.mergedInto, tab: null }, 'push')}>Open the current version</button></p>}
    {/* Decision: what the notice is (facts, description, key terms) first, then the review workspace, then the rest. */}
    {record && tab === 'decision' && <div className="pc-notice-section">
      <NoticeFacts id={id} record={record} reviews={reviews} documents={documents} workspace={available} />
      {source === 'bc-bid' && !award && showsPublishers && <PublisherNotices key={id} id={id} data={data} receipt={publisherReceipt.data} documents={documents} evidence={false} />}
      {available && !award && <KeyFacts recordId={id} portal={sourceName(source)} onCite={showCitation} onTab={setTab} />}
      {available ? <DecisionHeader recordId={id} sourceId={source} pursuit={decisionPursuit} onTab={setTab} /> : !workspace.isPending && <p className="rw-upgrade" role="note">{workspace.data?.reason ?? 'Update Zoer to use the review workspace. Existing search, pursuits, documents and AI review keep working.'} Requirements, changes and decisions appear here once it is available.</p>}
      {available && <h3 className="pc-notice-subhead">More about this notice</h3>}
      <Overview id={id} record={record} reviews={reviews} tags={detail.data.tags ?? []} onTab={setTab} onSaved={refresh} />
      <NoticeTaxonomy id={id} fingerprint={data.classificationLinkSet} />
      <NoticeHistorical data={data} />
    </div>}
    {/* Requirements: the requirement ledger first; the extracted fields follow, one jump away. */}
    {record && tab === 'requirements' && <>
      <RequirementsJump recordId={id} />
      <RequirementMatrix recordId={id} />
      <div id={`notice-fields-${id}`} className="pc-notice-fields"><NoticeFields recordId={id} portal={sourceName(source)} onCite={showCitation} /></div>
    </>}
    {/* Documents: the file list and viewer first; capture receipts, publisher checks and extracted text fold below. */}
    {record && tab === 'evidence' && <div className="pc-notice-section pc-docs-host">
      <Documents id={id} source={source} documents={documents} attachments={data.attachments} cite={cite} hasBcBidFiles={hasBcBidFiles} hasPublisherLinks={hasPublisherLinks}
        publisherDownload={hasNativeHost() && !hasBcBidFiles && publisherNotices.length === 1 ? publisherNotices[0] : undefined} onRefresh={refresh}
        onShowMissing={() => openFold(body.current, 'linked-files')} />
      <div className="pc-folds">
        <NoticeFiles id={id} source={source} attachments={data.attachments} documents={documents} checkPublishers={hasPublisherLinks} onRefresh={refresh} folded detailUrl={typeof data.detailUrl === 'string' ? data.detailUrl : null} />
        {source === 'bc-bid' && !award && showsPublishers && <details className="pc-fold" data-fold="publishers" open={!documents.length || undefined}>
          <summary data-zoer-disclosure="">Publisher notices · {count(publisherLinks.length)}</summary>
          <PublisherNotices key={id} id={id} data={data} receipt={publisherReceipt.data} documents={documents} evidence />
        </details>}
        {available && <EvidenceInventory id={id} documents={documents} attachments={data.attachments} onShowDocument={showDocument} />}
        {source === 'bc-bid' && !award && <div className="pc-fold pc-fold-capture"><SourceCapture detail={data} /></div>}
        {!award && <ParticipationCard key={`supplier-participation:${id}`} recordId={id} hideWhenEmpty
          sourceUrls={[...publisherNotices.map(link => link.url),
            ...(source !== 'bc-bid' && url?.startsWith('https://') ? [url] : [])]}
          reference={data.externalId && data.externalId !== data.processId ? data.externalId :
            data.opportunityId !== data.processId ? data.opportunityId : undefined} />}
      </div>
    </div>}
    {record && tab === 'changes' && <ChangesPanel recordId={id} onTab={setTab} />}
    {record && tab === 'activity' && <ReviewActivity recordId={id} documents={documents} />}
    {record && tab === 'ai' && <Ai id={id} reviews={reviews} documents={documents} onCite={showCitation} onRefresh={refresh} />}
  </div>;
  // Phones: the notice replaces the list as its own page, with Back at the top.
  if (layout === 'page') return <article ref={page} className="pc-notice" data-notice={id} data-layout="page" aria-label={`Notice: ${title}`}>
    <div className="pc-notice-back"><button type="button" className="pc-notice-back-btn" onClick={close}><ChevronLeft aria-hidden="true" className="h-4 w-4" />{backLabel}</button>{stepper}</div>
    <h2 className="pc-notice-page-title">{title}</h2>
    {head}{content}
  </article>;
  if (layout === 'dialog') return <Modal title={title} mobileSheet size="wide" onClose={close} headerContent={<div className="pc-notice" data-layout="dialog">{head}</div>}><div className="pc-notice" data-notice={id} data-layout="dialog">{content}</div></Modal>;
  return <>
    {expanded && <div className="pc-notice-backdrop" aria-hidden="true" onClick={() => setExpanded(false)} />}
    <aside className="pc-notice" data-notice={id} data-layout="panel" data-expanded={wide || undefined} aria-label={`Notice: ${title}`}>
      <div className="pc-notice-titlebar"><h2>{title}</h2>
        <div className="pc-notice-titletools">
          {stepper}
          <button type="button" className="pc-icon-btn" aria-pressed={expanded} aria-label={expanded ? 'Show as side panel' : 'Expand notice'} title={expanded ? 'Show as side panel (Esc)' : 'Expand'} onClick={() => setExpanded(!expanded)}>{expanded ? <Minimize2 aria-hidden="true" className="h-4 w-4" /> : <Maximize2 aria-hidden="true" className="h-4 w-4" />}</button>
          <button type="button" className="pc-icon-btn" aria-label="Close notice" onClick={close}><X aria-hidden="true" className="h-4 w-4" /></button>
        </div>
      </div>
      {head}{content}
    </aside>
  </>;
}

/** Open one folded Documents section and bring it into view. */
function openFold(root: HTMLElement | null, name: string) {
  const fold = root?.querySelector<HTMLDetailsElement>(`details[data-fold="${name}"]`);
  if (!fold) return;
  fold.open = true;
  requestAnimationFrame(() => fold.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

/**
 * The notice's sections as tabs. When they don't fit (a 460px side panel holds about four), the strip scrolls
 * sideways: the clipped edge fades and a chevron scrolls it, and the selected tab is always scrolled into view.
 */
function NoticeTabs({ id, tabs, tab, onTab }: { id: string; tabs: readonly (readonly [NoticeTabId, string])[]; tab: NoticeTabId; onTab(tab: NoticeTabId): void }) {
  const strip = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const measure = () => {
    const el = strip.current;
    if (!el) return;
    const next = { start: el.scrollLeft > 2, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 };
    setEdges(current => current.start === next.start && current.end === next.end ? current : next);
  };
  // Keep the selected tab inside the strip (with room for the chevrons), without scrolling the page itself.
  const reveal = () => {
    const el = strip.current, selected = el?.querySelector<HTMLElement>('[aria-selected=true]');
    if (!el || !selected) return;
    const pad = 32, left = selected.offsetLeft, right = left + selected.offsetWidth;
    if (left - pad < el.scrollLeft) el.scrollLeft = Math.max(0, left - pad);
    else if (right + pad > el.scrollLeft + el.clientWidth) el.scrollLeft = right + pad - el.clientWidth;
  };
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { reveal(); measure(); }) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [tabs.length]);
  useEffect(() => { reveal(); measure(); }, [tab, tabs.map(([, text]) => text).join('|')]);
  const scroll = (direction: 1 | -1) => strip.current?.scrollBy({ left: direction * Math.max(120, (strip.current.clientWidth ?? 0) * 0.6), behavior: 'smooth' });
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = tabs.findIndex(([value]) => value === tab), n = tabs.length;
    const next = event.key === 'ArrowRight' ? (index + 1) % n : event.key === 'ArrowLeft' ? (index - 1 + n) % n : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : -1;
    if (next < 0) return;
    event.preventDefault(); onTab(tabs[next][0]);
    (event.currentTarget.querySelectorAll<HTMLElement>('[role=tab]')[next])?.focus();
  };
  return <div className="pc-notice-tabbar" data-clip-start={edges.start || undefined} data-clip-end={edges.end || undefined}>
    {edges.start && <button type="button" className="pc-tab-scroll" data-side="start" tabIndex={-1} aria-label="Show earlier tabs" onClick={() => scroll(-1)}><ChevronLeft aria-hidden="true" className="h-4 w-4" /></button>}
    <div ref={strip} className="pc-notice-tabs" role="tablist" aria-label="Notice sections" onKeyDown={keys} onScroll={measure}>
      {tabs.map(([value, text]) =>
        <button key={value} id={`notice-tab-${id}-${value}`} type="button" role="tab" aria-selected={tab === value} aria-controls={`notice-panel-${id}`} tabIndex={tab === value ? 0 : -1} onClick={() => onTab(value)}>{text}</button>)}
    </div>
    {edges.end && <button type="button" className="pc-tab-scroll" data-side="end" tabIndex={-1} aria-label={`Show more tabs: ${tabs.length} in all`} onClick={() => scroll(1)}><ChevronRight aria-hidden="true" className="h-4 w-4" /></button>}
  </div>;
}

/** A line above the requirement ledger that jumps to the extracted fields below it (shared query with NoticeFields). */
function RequirementsJump({ recordId }: { recordId: string }) {
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const n = values.data ? uniqueRows(values.data).length : 0;
  if (!n) return null;
  return <p className="pc-jump"><span className="pc-card-meta">Requirements first, then {plural(n, 'extracted field')} (dates, submission, insurance, terms).</span>
    <button type="button" className="pc-link-btn" onClick={() => document.getElementById(`notice-fields-${recordId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>Jump to fields</button></p>;
}

/** Budget from extracted facts (buyer budget / estimated value only) when the review workspace has a current extraction. */
function useFactMoney(id: string, enabled: boolean) {
  const runs = useQuery({ queryKey: noticeKey(id, 'runs'), enabled, queryFn: () => readStageRuns(id) });
  const run = runs.data ? stageStatus(runs.data, 'extract').current : null;
  const facts = useQuery({ queryKey: noticeKey(id, 'facts', run?.id), enabled: enabled && !!run, queryFn: () => readFacts(id, run!.id) });
  return run && facts.data ? headerMoney(facts.data, true) : null;
}

/** File inventory, extraction versions, omitted material and cited passages (the review workspace's view of the documents). */
function EvidenceInventory({ id, documents, attachments, onShowDocument }: { id: string; documents: any[]; attachments: unknown; onShowDocument(documentId: string): void }) {
  const extractions = useQuery({ queryKey: noticeKey(id, 'extractions'), queryFn: () => readExtractions(id) });
  const runs = useQuery({ queryKey: noticeKey(id, 'runs'), queryFn: () => readStageRuns(id) });
  const [open, setOpen] = useState(''), [inspect, setInspect] = useState<{ type: 'requirement' | 'fact'; id: string } | null>(null);
  const spans = useQuery({ queryKey: noticeKey(id, 'extraction-spans', open), enabled: !!open, queryFn: () => readExtractionSpans(open) });
  const current = runs.data ? stageStatus(runs.data, 'extract').current : null, triaged = runs.data ? stageStatus(runs.data, 'triage').current : null;
  const gaps = coverageGaps(current?.coverage), limitations: string[] = Array.isArray(current?.coverage?.limitations) ? current!.coverage.limitations.map(String) : [];
  const extracted = new Set((extractions.data ?? []).map(item => item.documentId).filter(Boolean));
  const notExtracted = documents.filter(doc => doc.status === 'downloaded' && !extracted.has(doc.id));
  return <details className="pc-fold" data-fold="extracted">
    <summary data-zoer-disclosure="">Extracted text and cited passages{extractions.data?.length ? ` · ${plural(extractions.data.length, 'version')}` : ''}</summary>
    <section className="rw-panel" aria-label="Extracted text and cited passages">
    <dl className="rw-summary">
      <div><dt>Files</dt><dd>{documentSummary(documentCounts(documents, attachments))}</dd></div>
      <div><dt>AI scope</dt><dd>{scopeText(current?.coverage, current ? 'extract' : triaged ? 'triage' : null)}</dd></div>
      {gaps.length > 0 && <div><dt>Omitted material</dt><dd><ul>{gaps.map((gap, i) => <li key={i}>{gap.name}: {gap.reason}</li>)}</ul></dd></div>}
      {limitations.length > 0 && <div><dt>Limitations</dt><dd>{limitations.join('; ')}</dd></div>}
    </dl>
    {extractions.isPending ? <p className="rw-muted" role="status">Loading extracted text…</p> : extractions.error ? <p className="rw-error" role="alert">Could not load extracted text: {(extractions.error as Error).message}</p>
      : !extractions.data?.length ? <p className="rw-note">No extracted text yet. AI triage and extraction save the text they read here, so their citations keep pointing at the same words.</p>
      : <ul className="rw-nd-extractions">{extractions.data.map(item => <li key={item.id}>
        <div><strong>{item.sourceKind === 'notice' ? 'Saved notice text' : item.name}</strong> <span className="rw-note">{item.status === 'unreadable' ? 'Saved; no usable text extracted' : label(item.status)} · {plural(item.codePoints, 'character')} · extracted {when(item.createdAt)} · {item.extractorVersion}</span></div>
        {item.limitations.length > 0 && <small className="rw-note">{item.limitations.join('; ')}</small>}
        <div className="rw-actions">
          {(item.spans ?? 0) > 0 && <button type="button" className="pc-link-btn" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? '' : item.id)}>{open === item.id ? 'Hide' : 'Show'} {plural(item.spans ?? 0, 'cited passage')}</button>}
          {item.documentId && documents.some(doc => doc.id === item.documentId) && <button type="button" className="pc-link-btn" onClick={() => onShowDocument(item.documentId!)}>Show file</button>}
        </div>
        {open === item.id && (spans.isPending ? <p className="rw-muted" role="status">Loading passages…</p> : spans.error ? <p className="rw-error" role="alert">{(spans.error as Error).message}</p>
          : <ul className="rw-nd-passages">{(spans.data ?? []).map(span => <li key={span.id}><button type="button" onClick={() => setInspect({ type: span.targetType as 'requirement' | 'fact', id: span.targetId })}>“{span.quote.length > 220 ? `${span.quote.slice(0, 220)}…` : span.quote}”</button><small className="rw-note">{[span.targetType, span.page != null ? `page ${span.page}` : '', span.heading, span.alignment === 'unverified' ? 'quote not found in source' : ''].filter(Boolean).join(' · ')}</small></li>)}</ul>)}
      </li>)}</ul>}
    {notExtracted.length > 0 && <p className="rw-note">Saved but not read by AI triage or extraction yet: {notExtracted.map(doc => doc.name).join(', ')}.</p>}
    {inspect && <EvidenceInspector recordId={id} target={inspect} onClose={() => setInspect(null)} />}
  </section></details>;
}

/** The notice's key facts and description: the first thing on the Decision tab, above the review workspace, on every width. */
function NoticeFacts({ id, record, reviews, documents, workspace }: Pick<Parameters<typeof Overview>[0], 'id' | 'record' | 'reviews'> & { documents: Parameters<typeof documentCounts>[0]; workspace: boolean }) {
  const data = record.data, award = record.kind === 'award', review = latestReview(reviews);
  // One deadline format (list rows use the same): "Closes Tue, Dec 1 · 4 days left" / "Closed Oct 2"; award dates as the awards table shows them.
  const closing = cardDeadline(data.closingAt ?? data.closingDate ?? data.closingDateRaw, 'opportunity', Date.now()), awarded = awardDateCell(data.awardDate);
  const contract = award ? awardMoney(data.contractValue, data.currency) : '—';
  const factMoney = useFactMoney(id, workspace && !award);
  // Extracted facts win over the legacy review: only buyer budget / estimated value may fill the budget line.
  const budget = award ? null : factMoney ? { label: factMoney.headline.length === 1 ? factMoney.headline[0].label : factMoney.headline.length ? 'Buyer budget / estimated value' : 'Budget', text: factMoney.headline.length ? factMoney.headline.map(line => factMoney.headline.length > 1 ? `${line.label}: ${line.text}` : line.text).join('; ') : factMoney.text, ai: true, others: factMoney.others.map(line => ({ label: line.label, text: line.text })) } : buyerValue(review);
  const [more, setMore] = useState(false);
  const description = String(data.sourceDescriptionText || data.descriptionText || data.opportunityDescription || '');
  const region = cleanRegionText(data.region ?? data.issuingLocation);
  const facts: [string, string, string?][] = [
    award ? ['Awarded', awarded.future ? `${awarded.text} · after today, check the source` : awarded.text === '—' ? 'Not provided' : awarded.text] : ['Deadline', closing.text, closing.tone || undefined],
    ...(budget ? [[budget.label, budget.text, budget.ai ? 'ai' : undefined] as [string, string, string?], ...budget.others.map(o => [o.label, o.text, 'ai'] as [string, string, string?])] : [['Contract value', contract === '—' ? 'Not disclosed' : contract] as [string, string]]),
    ['Buyer', String(data.issuedBy || data.issuingOrganization || 'Not provided')],
    ...(award ? [['Supplier', String(data.successfulSupplier || 'Not provided')] as [string, string]] : [['Status', (status => `${status.text}${typeof data.status === 'string' && data.status.trim() && data.status.trim().toLowerCase() !== status.text.toLowerCase() ? ` · source says “${data.status.trim()}”` : ''}`)(rowStatus(data.status, data.closingAt ?? data.closingDate ?? data.closingDateRaw, record.kind))] as [string, string]]),
    ...(award ? [] : [['Place', placeText(data.place) || 'Not identified'] as [string, string]]),
    // The source's own region (CanadaBuys delivery regions), unless it only repeats the place.
    ...(!award && region && !data.regionFromPlace && region !== data.place?.municipality && region !== data.place?.regionalDistrict ? [['Region', region] as [string, string]] : []),
    ['Type', String(data.type || data.opportunityType || 'Not provided')],
    ['Documents', listedDocumentsText(data, documents) ?? documentSummary(documentCounts(documents, data.attachments))],
  ];
  return <div className="pc-notice-section">
    <div className="pc-facts-wrap"><dl className="pc-facts">{facts.map(([label, text, tone]) => <div key={label} data-tone={tone}><dt>{label}{tone === 'ai' ? <span aria-hidden="true"> ✦</span> : null}</dt><dd><Hint content={label === 'Deadline' ? deadlineLabel(data.closingAt ?? data.closingDate ?? data.closingDateRaw) : label === 'Place' && data.place ? placeHow(data.place) : undefined}><span>{text}</span></Hint></dd></div>)}</dl></div>
    {description && <section className="pc-description"><p data-clamped={!more && description.length > 600 || undefined}>{description}</p>{description.length > 600 && <button type="button" className="pc-link-btn" onClick={() => setMore(!more)}>{more ? 'Show less' : 'Show more'}</button>}</section>}
  </div>;
}

/** AI summary, bid/no-bid, contacts, possible duplicates and tags, below the decision workspace. */
function Overview({ id, record, reviews, tags, onTab, onSaved }: { id: string; record: any; reviews: any[]; tags: string[]; onTab(tab: NoticeTabId): void; onSaved(): void }) {
  const data = record.data, award = record.kind === 'award';
  const review = latestReview(reviews), verdict = latestEvidence(reviews, 'bid-no-bid');
  const [editing, setEditing] = useState(false), [draft, setDraft] = useState(tags.join(', ')), [saving, setSaving] = useState(false), [error, setError] = useState('');
  const { writes, ai } = useCapabilities();
  const saveTags = async (next = draft.split(',')) => {
    setSaving(true); setError('');
    try { await host('catalog.tags', { id, tags: [...new Set(next.map(t => t.trim()).filter(Boolean))] }); setEditing(false); onSaved(); }
    catch (e) { setError((e as Error).message); } finally { setSaving(false); }
  };
  return <div className="pc-notice-section">
    {review ? <section className="pc-card" aria-label="AI summary">
      <header><h3>AI summary</h3><span className="pc-card-links">{writes && (review.result.labels ?? []).some((label: string) => !tags.includes(label)) && <button type="button" className="pc-link-btn" disabled={saving} onClick={() => void saveTags([...tags, ...(review.result.labels ?? [])])}>Save as tags</button>}<button type="button" className="pc-link-btn" onClick={() => onTab('ai')}>Details</button></span></header>
      <p>{review.result.summary}</p><LabelChips labels={review.result.labels ?? []} />
      <p className="pc-card-meta">{[review.model, ago(review.created_at), coverageText(review)].filter(Boolean).join(' · ')}</p>
    </section> : writes && ai && <p className="pc-card-meta pc-ai-pointer">No AI summary yet. <button type="button" className="pc-link-btn" onClick={() => onTab('ai')}>Ask AI</button> can summarize and tag this notice.</p>}
    {verdict && <section className="pc-card" aria-label="Bid or no-bid"><header><h3>Bid / no-bid</h3><span className="pc-card-meta">{ago(verdict.created_at)}</span></header><p className="pc-verdict" data-verdict={verdictTone(verdict.result.fields?.recommendation)}>{verdictText(verdict.result.fields?.recommendation)}</p><p>{verdict.result.summary}</p></section>}
    <NoticeContacts contacts={data.contacts} />
    {!award && <PossibleDuplicates notice={noticeSummary(id, record)} />}
    <section className="pc-tags" aria-label="Tags"><h3>Tags</h3>
      {writes && editing ? <div className="pc-tag-editor"><input aria-label="Tags, comma-separated" value={draft} onChange={e => setDraft(e.target.value)} placeholder="e.g. shortlist-q4, partner: Dominion" /><Btn size="sm" disabled={saving} onClick={() => void saveTags()}>{saving ? 'Saving…' : 'Save'}</Btn><Btn size="sm" variant="ghost" onClick={() => { setEditing(false); setDraft(tags.join(', ')); }}>Cancel</Btn></div>
        : <div className="pc-tag-list">{tags.map(tag => <span key={tag} className="pc-tag">{tag}</span>)}{writes ? <button type="button" className="pc-link-btn" onClick={() => setEditing(true)}>{tags.length ? 'Edit' : 'Add tags'}</button> : !tags.length && <span className="pc-card-meta">No tags.</span>}</div>}
      {error && <p role="alert">{error}</p>}
</section>
    {(data.sourceFileName || data.importedAt) && <p className="procurement-coverage">Imported {formatWhen(data.importedAt, Date.now(), 'at an unrecorded time')}{data.sourceFileName ? ` from ${data.sourceFileName}` : ''}</p>}
  </div>;
}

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
function Documents({ id, source, documents, attachments, cite, hasBcBidFiles, hasPublisherLinks, publisherDownload, onRefresh, onShowMissing }: { id: string; source: string; documents: any[]; attachments: unknown; cite?: Cite; hasBcBidFiles: boolean; hasPublisherLinks: boolean; publisherDownload?: PublisherLink; onRefresh(): void; onShowMissing(): void }) {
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

const ACTIONS: [string, string][] = [['summary', 'Summarize & tag'], ['requirements', 'Mandatory requirements'], ['bid-no-bid', 'Bid / no-bid'], ['amendments', 'What changed in addenda?']];

function Ai({ id, reviews, documents, onCite, onRefresh }: { id: string; reviews: any[]; documents: any[]; onCite(documentId: string, quote: string): void; onRefresh(): void }) {
  const { writes, ai } = useCapabilities(), canRun = writes && ai;
  const models = useQuery({ queryKey: ['procurement-models'], queryFn: () => host('models'), staleTime: 60_000, enabled: canRun });
  const ready = (models.data?.models ?? []).filter((model: any) => model.authReady);
  const [modelId, setModelId] = useState('');
  useEffect(() => { if (!modelId && ready.length) setModelId(ready.some((m: any) => m.id === models.data.activeModelProfileId) ? models.data.activeModelProfileId : ready[0].id); }, [models.data]);
  const [running, setRunning] = useState(''), [error, setError] = useState(''), [question, setQuestion] = useState('');
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); lifecycle.current = controller; return () => controller.abort(); }, []);
  const docNames = Object.fromEntries(documents.map(doc => [doc.id, doc.name]));
  const askScope = { readable: documents.filter(hasUsableText).length, textless: documents.filter(doc => textState(doc) === 'none').length, pending: documents.filter(doc => textState(doc) === 'pending').length };
  const run = async (action: string) => {
    if (running || !modelId) return;
    setRunning(action); setError('');
    const cli = /^(codex|opencode|claude):/.test(modelId), computer = cli ? { computerId: modelId.slice(modelId.indexOf(':') + 1) } : {};
    try {
      if (action === 'summary') {
        const saved = await host('catalog.state');
        let prompt = saved.prompts?.find((item: any) => item.name === CATEGORY_PROMPT_NAME);
        if (!prompt) prompt = await host('catalog.prompts', { name: CATEGORY_PROMPT_NAME, prompt: CATEGORY_PROMPT });
        await runProcurementAction(cli ? 'records.review.cli' : 'records.review', { recordIds: [id], promptId: prompt.id, includeDocuments: true, force: true, ...computer }, lifecycle.current?.signal, { modelProfileId: modelId });
      } else {
        await runProcurementAction(cli ? 'records.evidence.cli' : 'records.evidence', { recordIds: [id], mode: action, ...(action === 'question' ? { question: question.trim() } : {}), ...computer }, lifecycle.current?.signal, { modelProfileId: modelId });
        if (action === 'question') setQuestion('');
      }
      onRefresh();
    } catch (e) { setError((e as Error).message); } finally { setRunning(''); }
  };
  const sorted = [...reviews].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return <div className="pc-notice-section">
    {canRun && <section className="pc-card pc-ask" aria-label="Ask AI about this notice">
      <header><h3>Ask about this notice</h3><label className="pc-ask-model"><span className="sr-only">Model</span><Select aria-label="Model" presentation="dropdown" searchable={false} value={modelId} disabled={!!running || !ready.length} onChange={e => setModelId(e.target.value)}>{!ready.length && <option value="">No ready model</option>}{ready.map((model: any) => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}</Select></label></header>
      <p className="pc-card-meta">{askScopeText(askScope)}</p>
      <div className="pc-ask-actions">{ACTIONS.map(([action, label]) => <Btn key={action} size="sm" variant={action === 'summary' && modelId ? 'primary' : 'secondary'} disabled={!!running || !modelId} onClick={() => void run(action)}>{running === action ? 'Running…' : label}</Btn>)}</div>
      <form className="pc-ask-question" onSubmit={event => { event.preventDefault(); if (question.trim()) void run('question'); }}>
        <input aria-label="Question about this notice" maxLength={1000} value={question} disabled={!!running} onChange={e => setQuestion(e.target.value)} placeholder="Ask a question, e.g. “Is a professional engineer’s seal required?”" />
        <Btn size="sm" type="submit" disabled={!!running || !modelId || !question.trim()}>{running === 'question' ? 'Asking…' : 'Ask'}</Btn>
      </form>
      {!models.isPending && !ready.length && <p className="pc-card-meta">Set up a model profile, or start a Codex or OpenCode computer, to use AI here.</p>}
      {running && <p role="status" className="pc-running"><span className="pc-spinner" aria-hidden="true" />Running on the server. You can close this notice; the result will be saved here.</p>}
      {error && <p role="alert">{error}</p>}

    </section>}
    {!sorted.length && <p className="procurement-coverage">No AI results yet.</p>}
    {sorted.map(review => <AiResult key={review.id} review={review} onCite={onCite} docNames={docNames} />)}
    {sorted.length > 0 && <p className="procurement-coverage">AI results can be wrong or incomplete. Check the cited documents and the official notice before you bid.</p>}
  </div>;
}

