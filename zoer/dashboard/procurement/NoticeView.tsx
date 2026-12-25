import { SourceCapture } from '../../../apps/dashboard/src/components/opportunities/SourceCapture';
import { count, plural } from '../format';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, ChevronUp, Maximize2, Minimize2, Star, X } from 'lucide-react';
import { Btn, Modal, Select } from '@zoer/plugin-ui/controls';
import { hasNativeHost, host } from '../bridge';
import { setStar } from '../backend';
import { readPublisherReceipt } from './publisher-downloads';
import { patchPluginQuery, usePluginLocation } from '../navigation';
import { safeSourceUrl, sourceId } from './catalog';
import { PURSUIT_STAGES, type PursuitStage } from './state-contract';
import { readProcurementState, saveProcurementState } from './state-client';
import { sourceName } from './display';
import { NoticeHideButton } from './Triage';
import { useCapabilities } from '../capabilities';
import { useReviewWorkspace } from '../review-workspace/actions';
import { DecisionHeader } from '../review-workspace/DecisionHeader';
import { RequirementMatrix } from '../review-workspace/RequirementMatrix';
import { NoticeFields } from '../review-workspace/NoticeFields';
import { KeyFacts } from '../review-workspace/KeyFacts';
import { readNoticeFieldValues, uniqueRows } from '../review-workspace/fields-queries';
import { ChangesPanel } from '../review-workspace/ChangesPanel';
import { ReviewActivity } from '../review-workspace/ReviewActivity';
import { LEGACY_TABS, NOTICE_TABS, noticeKey, readChanges, resolveNoticeTab, type NoticeTabId } from '../review-workspace/notice-queries';
import { useFocusTrap, useReturnFocus } from '../ui/focus';
import './notice.css';
import { AskAi } from './AskAi';
import { EvidenceInventory } from './EvidenceInventory';
import { NoticeDocuments, type Cite } from './NoticeDocuments';
import { NoticeFacts } from './NoticeFacts';
import { NoticeFiles } from './NoticeFiles';
import { NoticeHistorical } from './Historical';
import { NoticeOverview } from './NoticeOverview';
import { NoticeTabs } from './NoticeTabs';
import { NoticeTaxonomy } from './Taxonomy';
import { ParticipationCard } from './ParticipationCard';
import { PublisherNotices } from './PublisherNotices';
import { resolvedPublisherLinks } from './publisher-links';
import { noticeKeyAction } from './notice-keys';

/**
 * Route values: `decision|requirements|evidence|changes|activity|ai`; old `overview`/`documents` still open their tab.
 * The `evidence` tab holds the notice's files, so it reads "Documents · N" (N = saved documents); extracted values are
 * "Extracted facts" (the top-level Evidence page), never this tab.
 */
export type NoticeTab = NoticeTabId | 'overview' | 'documents';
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
  const page = useRef<HTMLElement>(null), body = useRef<HTMLDivElement>(null), titleRef = useRef<HTMLHeadingElement>(null), panelRef = useRef<HTMLElement>(null);
  const nav = useRef({ id, onPrevious, onNext, expanded });
  nav.current = { id, onPrevious, onNext, expanded };
  // The keyboard goes to the notice when it opens beside or instead of the list, and back to its row when it closes.
  // The sheet is a real dialog and does this itself.
  useReturnFocus(titleRef, { enabled: layout !== 'dialog', find: () => rowControl(nav.current.id) });
  useFocusTrap(panelRef, wide);
  useEffect(() => { if (layout === 'page') page.current?.scrollIntoView({ block: 'start' }); else body.current?.scrollTo?.({ top: 0 }); }, [id, layout]);
  // j/k step through the list while focus is not in a text field; Escape leaves the expanded view first.
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      // A dialog opened over the notice (an evidence inspector, a picker) keeps its keys.
      const dialog = event.target instanceof Element ? event.target.closest('dialog,[role=dialog]') : null;
      if (dialog && dialog !== panelRef.current && !dialog.querySelector(`[data-notice="${CSS.escape(nav.current.id)}"]`)) return;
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
  const facts = record && <>
    <NoticeFacts id={id} record={record} reviews={reviews} documents={documents} workspace={available} />
    {source === 'bc-bid' && !award && showsPublishers && <PublisherNotices key={id} id={id} data={data} receipt={publisherReceipt.data} documents={documents} evidence={false} />}
    {available && !award && <KeyFacts recordId={id} portal={sourceName(source)} onCite={showCitation} onTab={setTab} />}
  </>;
  const content = <div className="pc-notice-body" ref={body} role="tabpanel" id={`notice-panel-${id}`} aria-labelledby={`notice-tab-${id}-${tab}`}>
    {detail.isPending && <p role="status">Loading notice…</p>}
    {detail.error && <p role="alert">{detail.error.message}</p>}
    {missing && <div className="pc-card pc-card-empty" role="status"><header><h3>Notice not found</h3></header><p>No saved notice has this ID ({id}). It may have been merged into another listing or removed; the link may also be from another Zoer.</p></div>}
    {error && <p role="alert">{error}</p>}
    {record && !award && typeof data.mergedInto === 'string' && data.mergedInto && <p className="pc-replaced" role="note">
      {data.mergeReason === 'bc-bid-version' ? 'BC Bid moved this notice to a new process when it was amended. This earlier process is kept for reference; lists, totals and downloads use the current one.' : 'This row is folded into another saved record of the same notice; lists and totals count that record.'}{' '}
      <button type="button" className="pc-link-btn" onClick={() => patchPluginQuery({ notice: data.mergedInto, tab: null }, 'push')}>Open the current version</button></p>}
    {/* Decision: your decision, then what the notice is (facts, description, key terms), the AI suggestion, and the rest. */}
    {record && tab === 'decision' && <div className="pc-notice-section">
      {available ? <DecisionHeader key={id} recordId={id} sourceId={source} pursuit={decisionPursuit} onTab={setTab}>{facts}</DecisionHeader> : facts}
      {!available && !workspace.isPending && <p className="rw-upgrade" role="note">{workspace.data?.reason ?? 'Update Zoer to use the review workspace. Existing search, pursuits, documents and AI review keep working.'} Requirements, changes and decisions appear here once it is available.</p>}
      {available && <h3 className="pc-notice-subhead">More about this notice</h3>}
      <NoticeOverview id={id} record={record} reviews={reviews} tags={detail.data.tags ?? []} onTab={setTab} onSaved={refresh} />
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
      <NoticeDocuments id={id} source={source} documents={documents} attachments={data.attachments} cite={cite} hasBcBidFiles={hasBcBidFiles} hasPublisherLinks={hasPublisherLinks}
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
    {record && tab === 'ai' && <AskAi id={id} reviews={reviews} documents={documents} onCite={showCitation} onRefresh={refresh} />}
  </div>;
  // Phones: the notice replaces the list as its own page, with Back at the top.
  if (layout === 'page') return <article ref={page} className="pc-notice" data-notice={id} data-layout="page" aria-label={`Notice: ${title}`}>
    <div className="pc-notice-back"><button type="button" className="pc-notice-back-btn" onClick={close}><ChevronLeft aria-hidden="true" className="h-4 w-4" />{backLabel}</button>{stepper}</div>
    <h2 ref={titleRef} tabIndex={-1} className="pc-notice-page-title">{title}</h2>
    {head}{content}
  </article>;
  if (layout === 'dialog') return <Modal title={title} mobileSheet size="wide" onClose={close} headerContent={<div className="pc-notice" data-layout="dialog">{head}</div>}><div className="pc-notice" data-notice={id} data-layout="dialog">{content}</div></Modal>;
  return <>
    {expanded && <div className="pc-notice-backdrop" aria-hidden="true" onClick={() => setExpanded(false)} />}
    {/* Expanded, it covers the list, so it is a dialog: Tab stays inside and Escape returns it to the side. */}
    <aside ref={panelRef} className="pc-notice" data-notice={id} data-layout="panel" data-expanded={wide || undefined} aria-label={`Notice: ${title}`} {...(wide ? { role: 'dialog', 'aria-modal': true } : {})}>
      <div className="pc-notice-titlebar"><h2 ref={titleRef} tabIndex={-1}>{title}</h2>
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

/** The control that opens this notice in the list or table behind it. */
function rowControl(id: string): HTMLElement | null {
  const row = document.querySelector(`[data-row-id="${CSS.escape(id)}"]`);
  return row?.querySelector<HTMLElement>('.pc-row-title,button,a') ?? null;
}

/** Open one folded Documents section and bring it into view. */
function openFold(root: HTMLElement | null, name: string) {
  const fold = root?.querySelector<HTMLDetailsElement>(`details[data-fold="${name}"]`);
  if (!fold) return;
  fold.open = true;
  requestAnimationFrame(() => fold.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

/** A line above the requirement ledger that jumps to the extracted fields below it (shared query with NoticeFields). */
function RequirementsJump({ recordId }: { recordId: string }) {
  const values = useQuery({ queryKey: noticeKey(recordId, 'field-values'), queryFn: () => readNoticeFieldValues(recordId) });
  const n = values.data ? uniqueRows(values.data).length : 0;
  if (!n) return null;
  return <p className="pc-jump"><span className="pc-card-meta">Requirements first, then {plural(n, 'extracted field')} (dates, submission, insurance, terms).</span>
    <button type="button" className="pc-link-btn" onClick={() => document.getElementById(`notice-fields-${recordId}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>Jump to fields</button></p>;
}

