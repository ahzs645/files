import { EmptyState, Hint } from '../host-ui';
import { AdvancedMetadataFilters, MetadataFilters } from './MetadataFilters';
import { METADATA_FILTER_KEYS } from './metadata-filter';
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery as useCachedQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bookmark, Building2, Eye, EyeOff, Search, SlidersHorizontal, Sparkles, Star } from 'lucide-react';
import { SUGGESTED_ACTIONS } from '@bcbid/procurement-core';
import { Btn, Modal, Select } from '@zoer/plugin-ui/controls';
import { LayoutToggle, NoticeTable, TABLE_FILTER_PARAMS, TableColumnsButton, useTableColumns } from '../BidGrid';
import { useNarrowScreen } from '../mobile';
import { count, plural } from '../format';
import { host } from '../bridge';
import { useWorkspace, setStar } from '../backend';
import { useCapabilities } from '../capabilities';
import { navigatePlugin, patchPluginQuery, pluginHref, usePluginLocation } from '../navigation';
import { REVIEW_KEY, useReviewWorkspace } from '../review-workspace/actions';
import { Compare, CompareEmpty, COMPARE_MAX, COMPARE_MIN, compareReady } from '../review-workspace/Compare';
import { ChooseProfile } from '../review-workspace/ChooseProfile';
import { FitMatrix } from '../review-workspace/FitMatrix';
import { ReviewLine, SelectionActions } from '../review-workspace/OpportunityColumns';
import { DECISION_FILTERS, ELIGIBILITY_FILTERS, EVIDENCE_GAPS, EXTRACTED_FILTERS, EXTRACTED_TEXT, GAP_TEXT, REVIEW_PARAMS, dateChips, describeFilters, effectiveProfile, filterObject, fitOrderSql, needsWorkspace, opportunityPredicate, readOpportunityFilters, readRowReview, reviewChips } from '../review-workspace/opportunity-queries';
import { ProfilePicker } from '../review-workspace/ProfilePicker';
import { useActiveProfile } from '../review-workspace/profile-context';
import { label } from '../review-workspace/queries';
import { READINESS_BUCKETS, READINESS_TEXT, RELEVANCE_BUCKETS, RELEVANCE_TEXT } from '../review-workspace/queue';
import { captureSnapshot, manualSnapshot, setSelection, toggleSelected, useSelection, type SelectionSnapshot } from '../review-workspace/selection';
import { LIFECYCLE_FILTERS, SOURCES, buildProcurementQuery, checkStatementSize, labelKey, listKind } from './catalog';
import { SavedSearches } from './SavedSearches';
import { AlertSettings } from './AlertSettings';
import { EvidencePanel } from './EvidencePanel';
import { BulkTriage } from './BulkTriage';
import { BrowseEmpty } from './BrowseEmpty';
import { useListPlace } from './list-place';
import { NoticeView } from './NoticeView';
import { DuplicateFlag, PlaceFilter, usePageDuplicates } from './NoticeEnrichment';
import { LabelChips } from './AiResult';
import { LABEL_GROUPS, labelGroup } from './ai';
import { useLabelFacets, useRecordLabels } from './labels';
import { INVENTORY_SQL, inventoryTotal as allSourcesTotal, sourceName, sql } from './display';
import { ResultRow } from './ResultRow';
import { ExcludeWordsField, HiddenNotice, ProfileFilterLine, useHideNotices, useProfileFilterHits } from './Triage';
import { parseExcludeTerms } from './exclude';
import { type ProcurementFilters } from './state-contract';
import { savedFilterNotes, savedStatusScope, statusMenuOptions } from './browse-saved';
import { ANY_STATUS, browseDefaults, browseLayout, pinDefaultStatus } from './browse-defaults';

const WIDE = '(min-width: 1024px)', PHONE = '(max-width: 640px)';
const useMedia = (query: string) => useSyncExternalStore(listener => { const media = matchMedia(query); media.addEventListener('change', listener); return () => media.removeEventListener('change', listener); }, () => matchMedia(query).matches);
/** Wide screens show a notice beside the results; tablets open it as a sheet; phones as its own page with Back. */
function useWide() { return useMedia(WIDE); }
function usePhone() { return useMedia(PHONE); }
/** Source status values for the toolbar's Status filter (the same `status` parameter as Source metadata · Source status). */
const STATUS_SQL = "SELECT json_extract(data,'$.status') AS value, count(*) AS count FROM records WHERE kind='opportunity' AND coalesce(json_extract(data,'$.status'),'')!='' GROUP BY value ORDER BY count DESC, value LIMIT 20";
const LIFECYCLE_TEXT: Record<(typeof LIFECYCLE_FILTERS)[number], string> = { closed: 'Closed (incl. deadline passed)', awarded: 'Awarded', cancelled: 'Cancelled', unknown: 'Status or closing date unknown' };
// Views that used to be tabs on this page now live in their own sections.
const MOVED_VIEWS: Record<string, string> = { board: '/pursuits', market: '/analysis/sources', sources: '/sources' };
const BASE_PARAMS = ['search', 'source', 'kind', 'lifecycle', 'deadline', 'shortlist', 'region', 'category', 'buyer', 'supplier', 'classification', 'aiLabel', 'exclude', 'hidden', 'place', ...METADATA_FILTER_KEYS, ...TABLE_FILTER_PARAMS];
/** Notices hidden as not relevant: excluded unless the link asks to include them or show only them. */
const HIDDEN_TEXT = { include: 'Including hidden notices', only: 'Hidden notices only' } as const;
const PAGE = 25;

function FilterSelect({ name, value, onChange, options, any }: { name: string; value: string; onChange: (value: string) => void; options: [string, string][]; any: string }) {
  return <label><span>{name}</span><Select aria-label={name} presentation="dropdown" searchable={false} value={value} onChange={event => onChange(event.target.value)}><option value="">{any}</option>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</Select></label>;
}

/**
 * Opportunities: the saved-notice list (default), fit matrix (`view=matrix`) and comparison (`view=compare&ids=…`) over one
 * saved-notice catalog. Filters live in the URL, apply in SQL to the whole catalog, and include the shared queue.ts
 * review scope so every Home/Insights count drills into the same rows.
 */
export function Procurement() {
  const location = usePluginLocation();
  // Open opportunities, closing soonest, unless the link says otherwise (browse-defaults.ts); every filter below reads `params`.
  const browse = browseDefaults(new URLSearchParams(location.split('?')[1])), params = browse.params;
  const view = params.get('view') ?? '';
  const source = params.get('source') ?? '', search = params.get('search') ?? '';
  const region = params.get('region') || '', category = params.get('category') || '', buyer = params.get('buyer') || '', supplier = params.get('supplier') || '', classification = params.get('classification') || '';
  const metadataFilters = Object.fromEntries(METADATA_FILTER_KEYS.map(key => [key, params.get(key) || '']));
  const deadline: 'all' | 'week' = view === 'deadlines' || params.get('deadline') === 'week' ? 'week' : 'all';
  const kind = listKind(params.get('kind'), supplier, deadline === 'week');
  // Phones always get the list: a 390 px table shows only the checkbox, star and ID columns.
  const narrow = useNarrowScreen();
  const { table, toggle: layoutToggle } = browseLayout(params.get('layout'), narrow, view);
  const [one, many] = kind === 'award' ? ['award', 'awards'] : kind === 'opportunity' ? ['opportunity', 'opportunities'] : ['notice', 'notices'];
  const starred = params.get('shortlist') === '1', page = Math.max(0, Number(params.get('page')) || 0);
  const aiLabel = params.get('aiLabel') ?? '', noticeId = params.get('notice') ?? '', place = params.get('place') ?? '';
  const exclude = params.get('exclude') ?? '', excludeCount = parseExcludeTerms(exclude).length;
  const hiddenParam = params.get('hidden'), hidden = hiddenParam === 'include' || hiddenParam === 'only' ? hiddenParam : 'exclude';
  const wide = useWide(), phone = usePhone();
  const { model } = useWorkspace(), client = useQueryClient();
  const workspace = useReviewWorkspace(), available = !!workspace.data?.available;
  const { profileVersionId: active, versions } = useActiveProfile();
  const { scope, filters } = readOpportunityFilters(params);
  const profile = effectiveProfile(scope, active);
  const profileLabel = (id: string | null) => id === null ? 'No company profile' : (version => version ? `${version.name} · v${version.version}` : 'an unknown profile version')(versions.find(item => item.id === id));
  const profileText = profileLabel(profile);
  // Sorts: closing soonest for opportunities, recently updated for lists with awards (browse-defaults.ts); work fit needs the workspace.
  const sort: 'updated' | 'date-asc' | 'fit' = browse.sort === 'fit' && available ? 'fit' : browse.sort === 'deadline' || (browse.sort === 'fit' && kind === 'opportunity') ? 'date-asc' : 'updated';
  const [panel, setPanel] = useState<'' | 'filters' | 'saved'>(view === 'saved' || params.has('savedSearch') ? 'saved' : '');
  const [evidenceIds, setEvidenceIds] = useState<string[]>([]);
  const openNotice = (id: string) => patchPluginQuery({ notice: id }, noticeId ? 'replace' : 'push');
  const closeNotice = () => patchPluginQuery({ notice: '' });
  const [saving, setSaving] = useState(''), [error, setError] = useState('');
  const [tableTotal, setTableTotal] = useState<number | null>(null);
  const { collection, writes, ai } = useCapabilities();
  const selected = useSelection(), selectedIds = new Set(selected.map(row => row.id));
  const [snapshot, setSnapshot] = useState<SelectionSnapshot | null>(null), [capturing, setCapturing] = useState(false);
  const [typed, setTyped] = useState(search);
  useEffect(() => {
    if (MOVED_VIEWS[view]) navigatePlugin(MOVED_VIEWS[view], 'replace');
    else if (view === 'deadlines') patchPluginQuery({ view: null, deadline: 'week', kind: 'opportunity' });
    else if (view === 'saved') patchPluginQuery({ view: null });
  }, [view]);
  // Filters keep the matrix view (it re-counts the new scope); any other view returns to the table.
  const filter = (values: Record<string, string>) => patchPluginQuery({ ...pinDefaultStatus(values, browse.defaultStatus), view: view === 'matrix' ? 'matrix' : '', after: '', page: '', savedSearch: '' });
  // Typing updates the URL after a short pause instead of on every keystroke.
  useEffect(() => { setTyped(search); }, [search]);
  useEffect(() => { if (typed === search) return; const timer = setTimeout(() => filter({ search: typed }), 300); return () => clearTimeout(timer); }, [typed]);

  // One "now" per minute keeps query keys stable while deadlines stay current.
  const asOf = Math.floor(Date.now() / 60_000) * 60_000;
  // The table keeps one "now" while it is open, so the minute tick doesn't restart its loaded rows.
  const [tableAsOf] = useState(asOf);
  const waitForWorkspace = workspace.isPending && needsWorkspace(scope, filters);
  const review = opportunityPredicate(scope, filters, { profileVersionId: active, asOf, workspace: available });
  const lifecycleParam = params.get('lifecycle') ?? '', lifecycle = (LIFECYCLE_FILTERS as readonly string[]).includes(lifecycleParam) ? lifecycleParam as (typeof LIFECYCLE_FILTERS)[number] : undefined;
  const base = { ...metadataFilters, source, kind: kind === 'award' || kind === 'opportunity' ? kind : 'all', search, starred, deadline, lifecycle, region, category, buyer, supplier, classification, aiLabel, exclude, hidden, place, asOf } as const;
  let queryError='';
  let query: ReturnType<typeof buildProcurementQuery>;
  try { query = buildProcurementQuery({ ...base, sort: sort === 'fit' ? 'updated' : sort, order: sort === 'fit' ? fitOrderSql(profile) : undefined, where: review, offset: page * PAGE, limit: PAGE + 1 }); }
  catch(e) { queryError=(e as Error).message; query=buildProcurementQuery({where:{sql:'1=0',parameters:[]}}); }
  const list = useCachedQuery({ queryKey: ['catalog', 'procurement', query.statement, query.parameters], enabled: !!model && !queryError && !waitForWorkspace && view !== 'compare',
    queryFn: async () => { checkStatementSize(query.statement, query.countStatement); const head = await host('catalog.read', { ids: [] }); const [rows, count] = await Promise.all([sql(query.statement, query.parameters), sql(query.countStatement, query.countParameters)]); await host('catalog.read', { ids: [], revision: head.revision }); return { rows, total: Number(count[0]?.total ?? 0) }; }, refetchInterval: 30000 });
  const inventory = useCachedQuery({ queryKey: ['catalog', 'procurement-inventory'], enabled: !!model, queryFn: () => sql(INVENTORY_SQL), refetchInterval: 60000 });
  const rows = (list.data?.rows ?? []).slice(0, PAGE), hasMore = (list.data?.rows.length ?? 0) > PAGE, total = list.data?.total ?? 0;
  const ids = rows.map(row => String(row.id));
  useListPlace(noticeId, ids, phone);
  // Previous/next in the open notice follow this result page's row order. Only the list steps: the table, comparison
  // and matrix show their own order, so the notice opened from them gets no stepping. Undefined at either end.
  const stepIndex = noticeId && !table && view !== 'compare' && view !== 'matrix' ? rows.findIndex(row => String(row.id) === noticeId) : -1;
  const stepTo = (offset: number) => { const row = stepIndex < 0 ? undefined : rows[stepIndex + offset]; return row ? () => openNotice(String(row.id)) : undefined; };
  const onPrevious = stepTo(-1), onNext = stepTo(1), position = stepIndex < 0 ? undefined : { index: stepIndex + 1, total: rows.length };
  const rowReview = useCachedQuery({ queryKey: [...REVIEW_KEY, 'opportunity-rows', ids, profile, available], enabled: ids.length > 0 && !workspace.isPending && view !== 'compare' && view !== 'matrix' && !table, queryFn: () => readRowReview(ids, profile, available), refetchInterval: 60000 });
  const listShown = view !== 'matrix' && view !== 'compare' && !table;
  const labels = useRecordLabels(ids, !!model && listShown);
  const duplicates = usePageDuplicates(rows, !!model && listShown);
  const profileFilter = useProfileFilterHits(ids, profile, available && listShown);
  const hide = useHideNotices(setError);
  // The hide/undo line belongs to the list it was made in; another search or filter starts clean.
  useEffect(() => { hide.dismiss(); }, [query.where, query.countParameters.join('\u0000')]);
  const { facets, loading: facetsLoading } = useLabelFacets(panel === 'filters');
  const counts = new Map<string, number>();
  // Source counts follow the notice type, so "All sources" here matches the record pickers for the same type.
  for (const row of inventory.data ?? []) if (kind === 'all' || row.kind === kind) counts.set(row.sourceId, (counts.get(row.sourceId) ?? 0) + Number(row.count));
  const sources = [...SOURCES.map(item => item.id), ...[...counts.keys()].filter(id => !SOURCES.some(item => item.id === id))];
  // A local copy of a BC Bid notice counts in its own source but once in the all-source total.
  const inventoryTotal = allSourcesTotal(inventory.data, kind);

  const toggleStar = async (row: any) => {
    setSaving(row.id); setError('');
    try { await setStar(row.kind, row.kind === 'award' ? row.importKey : row.sourceKey, !row.starred); await client.invalidateQueries({ queryKey: ['catalog'] }); }
    catch (e) { setError((e as Error).message); } finally { setSaving(''); }
  };
  const statusScope = savedStatusScope(params.get('open') === '1', lifecycle);
  const savedFilters: ProcurementFilters = { ...metadataFilters, source, kind: kind === 'opportunity' || kind === 'award' ? kind : 'all', search, region, category, buyer, supplier, classification, deadline, shortlist: starred, exclude, place, ...(statusScope ? { statusScope } : {}), ...(aiLabel ? { aiLabel } : {}) };
  // A saved search applies its status: Open or a lifecycle state, else its source status, else "Any status" (older
  // searches stored only a source status and always matched every other status).
  const applySaved = ({ statusScope: savedScope, aiLabel: savedTag, ...saved }: ProcurementFilters) => { filter({ ...Object.fromEntries(METADATA_FILTER_KEYS.map(key=>[key,saved[key]??''])), ...saved, status: saved.status || (savedScope ? '' : ANY_STATUS), open: savedScope === 'open' ? '1' : '', lifecycle: savedScope && savedScope !== 'open' ? savedScope : '', aiLabel: savedTag ?? '', shortlist: saved.shortlist ? '1' : '', deadline: saved.deadline === 'week' ? 'week' : '', classification: saved.classification ?? '', exclude: saved.exclude ?? '', place: saved.place ?? '' }); setPanel(''); };
  // The Status select shows the Open scope and the toolbar's "AI extracted" chip its filter, so neither repeats as a chip.
  const chips = reviewChips(params, profileLabel).filter(([keys]) => keys[0] !== 'open' && keys[0] !== 'extracted');
  const dates = dateChips(params), extracted = filters.extracted;
  const reviewCount = chips.filter(([keys]) => keys[0] !== 'profile').length;
  // "Open" is the review scope and Closed/Awarded/Cancelled/Unknown the effective lifecycle (lifecycle.ts: a notice the
  // source still calls "Open" after its closing date is Closed); "Source says …" values are the source's own text.
  const statusParam = params.get('status') ?? '', statusValue = params.get('open') === '1' ? 'open' : lifecycle ? 'e:' + lifecycle : statusParam ? 's:' + statusParam : ANY_STATUS;
  // While the toolbar picks one status, every row repeats it, so the table leaves Status out until "Columns" says otherwise.
  const tableColumns = useTableColumns(kind === 'award' ? 'award' : 'opportunity', kind === 'opportunity' && statusValue !== ANY_STATUS ? ['status'] : []);
  // Status sits in the toolbar and counts as a filter only when it is not the default Open; "More filters" counts the sheet.
  const statusActive = statusValue !== 'open';
  const extraCount = [...Object.entries(metadataFilters).filter(([key]) => key !== 'status').map(([, value]) => value), region, category, buyer, supplier, classification, aiLabel, place, excludeCount > 0, hidden !== 'exclude', kind !== 'opportunity' && deadline !== 'week'].filter(Boolean).length + reviewCount;
  const activeCount = extraCount + [source, statusActive, deadline === 'week', starred, extracted].filter(Boolean).length;
  const clearAll = () => { setTyped(''); filter(Object.fromEntries([...BASE_PARAMS, ...REVIEW_PARAMS].map(key => [key, '']))); };
  // Rail filters narrow the table only, so "matching" counts and Select all use the shared list scope.
  const railFilters = table && TABLE_FILTER_PARAMS.some(key => params.get(key));
  const shown = table && tableTotal !== null ? tableTotal : total;
  const description = describeFilters(params, profileText, sourceName);
  const snapshotMeta = { description, filters: filterObject(params), profileVersionId: profile, profileText };

  const selectAll = async () => {
    setCapturing(true); setError('');
    try { setSnapshot(await captureSnapshot({ sql: query.where, parameters: query.countParameters }, snapshotMeta)); }
    catch (e) { setError((e as Error).message); } finally { setCapturing(false); }
  };
  const compare = () => patchPluginQuery({ view: 'compare', ids: selected.map(row => row.id).join(','), notice: '' }, 'push');

  const sourceSelect = <Select aria-label="Source" value={source} onChange={event => filter({ source: event.target.value })}><option value="">All sources{inventory.data ? ` · ${inventoryTotal.toLocaleString()}` : ''}</option>{sources.map(id => <option key={id} value={id}>{sourceName(id)}{counts.has(id) ? ` · ${counts.get(id)!.toLocaleString()}` : ''}</option>)}</Select>;
  const statuses = useCachedQuery({ queryKey: ['catalog', 'procurement-statuses'], enabled: !!model, queryFn: () => sql(STATUS_SQL), staleTime: 60_000 });
  const statusOptions = statusMenuOptions((statuses.data ?? []).map(row => String(row.value)), statusParam);
  const statusSelect = <Select aria-label="Status" value={statusValue} onChange={event => { const value = event.target.value; filter({ open: value === 'open' ? '1' : '', lifecycle: value.startsWith('e:') ? value.slice(2) : '', status: value.startsWith('s:') ? value.slice(2) : value === ANY_STATUS ? ANY_STATUS : '' }); }}><option value={ANY_STATUS}>Any status</option><option value="open">Open</option>{LIFECYCLE_FILTERS.map(value => <option key={value} value={'e:' + value}>{LIFECYCLE_TEXT[value]}</option>)}{statusOptions.map(value => <option key={value} value={'s:' + value}>Source says “{value}”</option>)}</Select>;
  const closingChip = <button type="button" className="pc-chip" aria-pressed={deadline === 'week'} onClick={() => filter(deadline === 'week' ? { deadline: '' } : { deadline: 'week', kind: 'opportunity' })}>Closing in 7 days</button>;
  const shortlistChip = <button type="button" className="pc-chip" aria-pressed={starred} onClick={() => filter({ shortlist: starred ? '' : '1' })}><Star aria-hidden="true" className="h-3.5 w-3.5" />Shortlisted</button>;
  // Notices the AI extraction pipeline has read (key terms and requirements on the notice); needs the review workspace.
  const extractedChip = available && <Hint content={extracted ? 'Show every notice again' : 'Only notices whose documents the AI extraction has read. Their key terms are on the notice’s Requirements tab.'} action><button type="button" className="pc-chip pc-chip-extracted" aria-pressed={!!extracted} onClick={() => filter({ extracted: extracted ? '' : 'yes' })}><Sparkles aria-hidden="true" className="h-3.5 w-3.5" />{extracted === 'check' ? 'AI extracted · to check' : 'AI extracted'}</button></Hint>;
  const extraFields = <MetadataFilters params={params} filter={filter} />;
  const reviewFields = <section className="pc-facets" aria-label="Review filters"><h3>Review ({profileText})</h3>
    {!available && <p className="procurement-coverage">{workspace.isPending ? 'Checking the review workspace…' : 'Assessment, triage and decision filters need the review workspace. Evidence gaps from saved files still work.'}</p>}
    <div className="pc-extra-fields">
      <FilterSelect name="Evidence gap" value={filters.gap ?? ''} onChange={value => filter({ gap: value })} any="Any evidence" options={EVIDENCE_GAPS.filter(gap => available || !['triage', 'extract'].includes(gap)).map(gap => [gap, GAP_TEXT[gap]])} />
      {available && <>
        <FilterSelect name="Work fit" value={scope.relevance ?? ''} onChange={value => filter({ relevance: value })} any="Any work fit" options={RELEVANCE_BUCKETS.map(bucket => [bucket, RELEVANCE_TEXT[bucket]])} />
        <FilterSelect name="Readiness" value={scope.readiness ?? ''} onChange={value => filter({ readiness: value })} any="Any readiness" options={READINESS_BUCKETS.map(bucket => [bucket, READINESS_TEXT[bucket]])} />
        <FilterSelect name="Eligibility" value={filters.eligibility ?? ''} onChange={value => filter({ eligibility: value })} any="Any eligibility" options={ELIGIBILITY_FILTERS.map(value => [value, label(value)])} />
        <FilterSelect name="Next action" value={filters.action ?? ''} onChange={value => filter({ action: value })} any="Any next action" options={SUGGESTED_ACTIONS.map(value => [value, label(value)])} />
        <FilterSelect name="Human decision" value={filters.decision ?? ''} onChange={value => filter({ decision: value })} any="Any decision" options={DECISION_FILTERS.map(value => [value, value === 'none' ? 'No decision recorded' : label(value)])} />
        <FilterSelect name="AI extraction" value={extracted ?? ''} onChange={value => filter({ extracted: value })} any="Extracted or not" options={EXTRACTED_FILTERS.map(value => [value, EXTRACTED_TEXT[value]])} />
        <FilterSelect name="Assessment" value={scope.assessed === 'none' ? 'none' : filters.assessedYes ? 'yes' : ''} onChange={value => filter({ assessed: value })} any="Assessed or not" options={[['yes', 'Assessed for this profile'], ['none', 'Not assessed for this profile']]} />
      </>}
    </div>
  </section>;

  // Tags that name the notice's own buyer or place ("BC Hydro", "Nanaimo, BC") are listed apart from the work types.
  const placeLike = new Set(facets?.placeLike ?? []), PLACE_GROUP = 'Buyer or place';
  const facetGroup = (name: string) => placeLike.has(name) ? PLACE_GROUP : labelGroup(name);
  const aiFacets = <section className="pc-facets" aria-label="AI tags"><h3>AI tags</h3>
    {facetsLoading && <p className="procurement-coverage">Reading AI reviews…</p>}
    {facets && !facets.counts.length && <p className="procurement-coverage">No notices have AI tags yet.{writes && ai ? ' Open a notice’s Ask AI tab and choose Summarize & tag, or review several in Operations › AI reviews.' : ''}</p>}
    {facets && [...LABEL_GROUPS, PLACE_GROUP].map(group => { const items = facets.counts.filter(([name]) => facetGroup(name) === group).slice(0, 16); return items.length ? <div key={group}><h4>{group}</h4><div className="pc-labels">{items.map(([name, count]) => { const on = !!aiLabel && labelKey(aiLabel) === labelKey(name); return <button key={name} type="button" className="pc-label" data-group={group === PLACE_GROUP ? undefined : group} aria-pressed={on} onClick={() => filter({ aiLabel: on ? '' : name })}>✦ {name} · {count}</button>; })}</div></div> : null; })}
    {facets && facets.counts.length > 0 && <p className="procurement-coverage">From the newest AI review of {facets.reviewed.toLocaleString()} notice{facets.reviewed === 1 ? '' : 's'}. One tag matches every spelling of it (case, spaces and hyphens).</p>}
  </section>;

  // The saved-notice list keeps its original compact rows; review work adds one quiet line only where it exists.
  const results = <>
    {queryError && <p role="alert" className="pc-error">{queryError}</p>}
    {!workspace.isPending && !available && rows.length > 0 && <p className="rw-upgrade">{workspace.data?.reason ?? 'Update Zoer to use the review workspace.'}</p>}
    <div className="pc-results">{rows.map(row => {
      const isHidden = Number(row.hidden) === 1;
      const evidence = rowReview.data?.get(row.id)?.evidence, title = row.title || 'untitled notice';
      return <ResultRow key={row.id} row={row} asOf={asOf} writes={writes} checked={selectedIds.has(row.id)} open={row.id === noticeId} onOpen={() => openNotice(row.id)} openScope={statusValue === 'open'}
        documents={evidence && { checked: evidence.discoveryChecked, hasLinks: evidence.hasLinks, downloaded: evidence.downloaded }}
        onCheck={checked => toggleSelected({ id: row.id, title: row.title, updatedAt: row.catalogUpdatedAt }, checked)} flags={<DuplicateFlag matches={duplicates.get(row.id)} />}
        side={writes && <>
          <Hint content={row.starred ? 'Shortlisted · remove from shortlist' : 'Shortlist'} action><button type="button" className="pc-star" disabled={!!saving} aria-pressed={!!row.starred} aria-label={`${row.starred ? 'Remove from shortlist' : 'Shortlist'}: ${row.title}`} onClick={() => void toggleStar(row)}><Star aria-hidden="true" className="h-4 w-4" fill={row.starred ? 'currentColor' : 'none'} /></button></Hint>
          {/* Hide sits apart from Shortlist and says what it does; Undo appears at the bottom of the list right after. */}
          <Hint content={isHidden ? 'Show this notice in lists again' : 'Hide from lists. It stays saved; Undo appears right after.'} action><button type="button" className="pc-row-hide" disabled={hide.busy.includes(row.id)} aria-pressed={isHidden} aria-label={isHidden ? `Show again: ${title}` : `Hide: ${title}`} onClick={() => void hide.apply([{ id: row.id, title: row.title }], !isHidden)}>
            {isHidden ? <Eye aria-hidden="true" className="h-4 w-4" /> : <EyeOff aria-hidden="true" className="h-4 w-4" />}<span className="pc-row-hide-label" aria-hidden="true">{isHidden ? 'Show' : 'Hide'}</span>
          </button></Hint>
        </>}>
        {!!labels.get(row.id)?.length && <div className="pc-row-labels"><LabelChips labels={labels.get(row.id)!} limit={4} /></div>}
        {available && <ReviewLine review={rowReview.data?.get(row.id)} profileText={profileText} />}
        {available && <ProfileFilterLine hits={profileFilter.hits.get(row.id)} />}
      </ResultRow>;
    })}</div>
    {/* The hide/undo status stays in view at the bottom of the list, wherever the hidden row was. */}
    <div className="pc-undo-dock"><HiddenNotice change={hide.last} busy={hide.busy.length > 0} onUndo={() => void hide.undo()} onDismiss={hide.dismiss} onShowHidden={hidden === 'exclude' ? () => filter({ hidden: 'include' }) : undefined} /></div>
    {rowReview.isError && <p role="alert" className="rw-error">Could not load review details: {rowReview.error.message}. <Btn size="sm" variant="secondary" onClick={() => void rowReview.refetch()}>Retry</Btn></p>}
    {(page > 0 || hasMore) && <div className="pc-pager"><Btn size="sm" variant="secondary" disabled={!page} onClick={() => patchPluginQuery({ page: page > 1 ? String(page - 1) : '' }, 'push')}>Previous</Btn><span>Showing {count(page * PAGE + 1)}–{count(page * PAGE + rows.length)} of {count(total)}</span><Btn size="sm" variant="secondary" disabled={!hasMore || list.isFetching} onClick={() => patchPluginQuery({ page: String(page + 1) }, 'push')}>Next</Btn></div>}
  </>;

  const selectionKey = selected.map(row => row.id).join('\n'), metaKey = JSON.stringify(snapshotMeta);
  const manual = useMemo(() => selected.length > 0 ? manualSnapshot(selected.map(row => row.id), snapshotMeta) : null, [selectionKey, metaKey]);
  const snapshotStale = snapshot && snapshot.description.join('|') !== description.join('|');
  const selectAllButton = writes && total > 0 && !railFilters && <Btn size="sm" variant="ghost" disabled={capturing || !list.data} onClick={() => void selectAll()}>{capturing ? 'Capturing…' : `Select all ${total.toLocaleString()} matching`}</Btn>;
  const sortSelect = <Select aria-label="Sort" presentation="dropdown" searchable={false} value={sort === 'date-asc' ? 'deadline' : sort} onChange={event => patchPluginQuery({ sort: event.target.value, page: '' })}><option value="updated">Recently updated</option><option value="deadline">Closing soonest</option>{available && <option value="fit">Work fit</option>}</Select>;
  // One count line for list and table: "1,568 open opportunities" (the status prefix only for the Open scope).
  const countText = plural(shown, (kind === 'opportunity' && statusValue === 'open' ? 'open ' : '') + one, (kind === 'opportunity' && statusValue === 'open' ? 'open ' : '') + many);
  const kindChip = kind !== 'opportunity' && deadline !== 'week' ? kind === 'award' ? 'Awards only' : 'Opportunities and awards' : '';
  // Active filters as removable chips. In the list and table they share the count's line, saving a row above the results.
  const chipList = (aiLabel || place || chips.length > 0 || dates.length > 0 || excludeCount > 0 || hidden !== 'exclude' || kindChip || railFilters) ? <>
      {kindChip && <Hint content="This page lists opportunities. Contract awards have their own page under Insights › Awards." action><button type="button" className="pc-label" aria-label={`Remove filter: ${kindChip}`} onClick={() => filter({ kind: supplier ? 'opportunity' : '' })}>{kindChip} ×</button></Hint>}
      {railFilters && <button type="button" className="pc-label" aria-label="Remove table filters from an older link" onClick={() => filter(Object.fromEntries(TABLE_FILTER_PARAMS.map(key => [key, ''])))}>Table filters from an older link ×</button>}
      {place && <button type="button" className="pc-label" aria-label={`Remove place filter: ${place.replace(/^(m|rd):/, '')}`} onClick={() => filter({ place: '' })}>Place: {place.replace(/^(m|rd):/, '')} ×</button>}
      {excludeCount > 0 && <Hint content={parseExcludeTerms(exclude).join(', ')} action><button type="button" className="pc-label" aria-label={`Remove exclude words: ${parseExcludeTerms(exclude).join(', ')}`} onClick={() => filter({ exclude: '' })}>Excluding {excludeCount} word{excludeCount === 1 ? '' : 's'} ×</button></Hint>}
      {hidden !== 'exclude' && <button type="button" className="pc-label" aria-label={`Remove filter: ${HIDDEN_TEXT[hidden]}`} onClick={() => filter({ hidden: '' })}>{HIDDEN_TEXT[hidden]} ×</button>}
      {aiLabel && <button type="button" className="pc-label" data-group={labelGroup(aiLabel)} aria-label={`Remove AI tag filter: ${aiLabel}`} onClick={() => filter({ aiLabel: '' })}>✦ {aiLabel} ×</button>}
      {[...dates, ...chips].map(([keys, text]) => <button key={keys.join()} type="button" className="pc-label" aria-label={`Remove filter: ${text}`} onClick={() => filter(Object.fromEntries(keys.map(key => [key, ''])))}>{text} ×</button>)}
  </> : null;
  const chipsInBar = !snapshot && !(manual && writes) && view !== 'matrix';
  let bar: ReactNode;
  if (snapshot) bar = <>
    <span role="status"><strong>{snapshot.ids.length.toLocaleString()}</strong> in a frozen selection · captured {new Date(snapshot.capturedAt).toLocaleTimeString()}{snapshot.note && <span className="rw-warn"> {snapshot.note}</span>}{snapshotStale && <span className="rw-warn"> Filters changed since capture; actions still use the frozen list.</span>}<Btn size="sm" variant="ghost" onClick={() => setSnapshot(null)}>Clear</Btn></span>
    <div className="procurement-actions pc-selection-actions"><SelectionActions snapshot={snapshot} workspace={available} onError={setError} /></div>
  </>;
  else if (manual && writes) bar = <>
    <span role="status"><strong>{selected.length.toLocaleString()}</strong> selected{selectAllButton}<Btn size="sm" variant="ghost" onClick={() => setSelection([])}>Clear</Btn></span>
    <div className="procurement-actions pc-selection-actions">
      <BulkTriage rows={selected} onHide={rows => hide.apply(rows, true)} onDone={() => setSelection([])} />
      <Btn size="sm" variant="secondary" disabled={selected.length < COMPARE_MIN || selected.length > COMPARE_MAX} tooltip={`Compare ${COMPARE_MIN}–${COMPARE_MAX} notices against one profile`} onClick={compare}>Compare</Btn>
      <SelectionActions snapshot={manual} workspace={available} onError={setError} aiItems={[{ label: selected.length > 3 ? 'Ask AI about these notices (select 1–3)' : 'Ask AI about these notices', disabled: selected.length > 3, onClick: () => setEvidenceIds(selected.map(row => row.id)) }]} />
    </div>
  </>;
  else bar = <>
    <span className="pc-resultbar-start"><span role="status">{(table ? tableTotal === null : list.isPending && !waitForWorkspace) ? 'Loading…' : countText}</span>{chipList && <span className="pc-active-filters">{chipList}</span>}{activeCount > 0 && <Btn size="sm" variant="ghost" onClick={clearAll}>Clear filters</Btn>}</span>
    {/* The table sorts by its column headers, so the list's Sort menu is hidden there; `sort` stays in the link for when the reader returns to List. Phones keep Sort here and "Assess as" in Filters. */}
    <span className="pc-resultbar-end">{available && <span className="pc-resultbar-profile"><ProfilePicker /></span>}{table ? <TableColumnsButton columns={tableColumns} /> : <label className="pc-sort"><span className="pc-sort-label">Sort</span>{sortSelect}</label>}</span>
  </>;

  // Matrix: the same scope without the matrix's own axes (they become the cells).
  const matrixScope = { ...scope, relevance: undefined, readiness: undefined, assessed: undefined };
  const matrixWhere = view === 'matrix' ? buildProcurementQuery({ ...base, where: opportunityPredicate(matrixScope, { ...filters, assessedYes: undefined }, { profileVersionId: active, asOf, workspace: available }) }) : null;
  const ignored = [scope.relevance && 'work fit', scope.readiness && 'readiness', (scope.assessed || filters.assessedYes) && 'assessment'].filter(Boolean) as string[];
  const compareIds = (params.get('ids') ?? '').split(',').filter(Boolean);
  // Search goes to the table itself, whose search also knows mapped buyer names.
  const tableQuery = table ? buildProcurementQuery({ ...base, asOf: tableAsOf, search: '', where: opportunityPredicate(scope, filters, { profileVersionId: active, asOf: tableAsOf, workspace: available }) }) : null;
  const tableSelection = writes ? { has: (id: string) => selectedIds.has(id), toggle: (row: { id: string; title: string }, on: boolean) => toggleSelected(row, on) } : undefined;

  const compareTargets = compareIds.length ? compareIds : selected.map(row => row.id);
  // Views that cannot use the filters (Compare, a blocked matrix) show their own state without the filter toolbar.
  const matrixBlocked = view === 'matrix' && (!available || !profile);
  const showToolbar = view !== 'compare' && !matrixBlocked;

  // Nothing matched: say which status was searched and offer the same search over every status.
  const statusWord = kind === 'opportunity' && !scope.queue ? statusValue === 'open' ? 'open' : lifecycle && lifecycle !== 'unknown' ? lifecycle : '' : '';
  const anyStatus = statusValue === ANY_STATUS || scope.queue || queryError || review.unavailable ? null
    : buildProcurementQuery({ ...base, status: '', lifecycle: undefined, asOf: tableAsOf, where: opportunityPredicate({ ...scope, open: undefined }, filters, { profileVersionId: active, asOf: tableAsOf, workspace: available }) });
  const emptyNote = review.unavailable ?? (search.trim() || activeCount ? undefined : !collection ? `This copy has no saved ${many}.` : !inventoryTotal ? `No ${many} are saved yet. Collect them from Sources.` : undefined);
  const empty = <BrowseEmpty one={one} many={many} status={statusWord} search={search.trim()} note={emptyNote} hiddenLeftOut={hidden === 'exclude'} collection={collection}
    filters={activeCount > 0 ? description.filter(line => !line.startsWith('Search: ')) : []} anyStatus={anyStatus} onAnyStatus={() => filter({ open: '', lifecycle: '', status: ANY_STATUS })} onClear={activeCount > 0 || search.trim() ? clearAll : undefined} />;

  if (noticeId && phone) return <section className="procurement-workspace" aria-label="Opportunities"><NoticeView id={noticeId} layout="page" backLabel={view === 'compare' ? 'Back to comparison' : view === 'matrix' ? 'Back to matrix' : 'Back to opportunities'} onClose={closeNotice} onPrevious={onPrevious} onNext={onNext} position={position} /></section>;
  return <section className="procurement-workspace" data-layout={table ? 'table' : undefined} aria-label="Opportunities">
    {showToolbar && <><div className="pc-toolbar">
      <label className="pc-search"><Search aria-hidden="true" className="h-4 w-4" /><span className="sr-only">Search {many}</span><input type="search" aria-label={`Search ${many}`} placeholder={`Search ${many}`} value={typed} onChange={event => setTyped(event.target.value)} /></label>
      <div className="pc-inline-filters">{sourceSelect}{statusSelect}{closingChip}{shortlistChip}{extractedChip}</div>
      <Btn variant="secondary" className="pc-more" aria-haspopup="dialog" aria-label={activeCount ? `Filters, ${activeCount} active` : 'Filters'} onClick={() => setPanel('filters')}><SlidersHorizontal aria-hidden="true" className="h-4 w-4" /><span className="pc-label-wide">More filters</span><span className="pc-label-narrow">Filters</span><span className="pc-count pc-count-wide" hidden={!extraCount}>{extraCount}</span><span className="pc-count pc-count-narrow" hidden={!activeCount}>{activeCount}</span></Btn>
      <Btn variant="secondary" aria-haspopup="dialog" aria-label="Saved searches" tooltip="Saved searches and alerts" onClick={() => setPanel('saved')}><Bookmark aria-hidden="true" className="h-4 w-4" /><span className="pc-label-saved">Saved</span></Btn>
    </div>
    {scope.profile !== undefined && <p className="rw-warn">This link shows {profileText}; your chosen profile is ignored until you remove it.</p>}
    {chipList && !chipsInBar && <div className="pc-active-filters">{chipList}</div>}</>}

    {view === 'compare' ? !compareReady(compareTargets) ? <CompareEmpty selected={compareTargets.length} />
        : <><div className="pc-back-row"><Btn size="sm" variant="ghost" icon={<ArrowLeft aria-hidden="true" className="h-4 w-4" />} onClick={() => patchPluginQuery({ view: '', ids: '' }, 'push')}>Back to Browse</Btn></div><Compare ids={compareTargets} profileVersionId={profile} profileText={profileText} workspace={available} onOpen={openNotice} onEvidence={setEvidenceIds} /></>
      : view === 'matrix' ? !available ? <p className="rw-upgrade">{workspace.isPending ? 'Checking the review workspace…' : workspace.data?.reason ?? 'Update Zoer to use the review workspace.'}</p>
        : !profile ? active ? <div className="rw-profile-prompt"><EmptyState icon={<Building2 aria-hidden="true" />} title="This link sets no company profile" description="The fit matrix needs a profile. Show it with the profile chosen in “Assess as” instead." action={<Btn size="sm" variant="primary" onClick={() => patchPluginQuery({ profile: '' })}>Use {profileLabel(active)}</Btn>} /></div> : <ChooseProfile picker />
        : review.unavailable ? <p className="rw-upgrade">{review.unavailable}</p>
        : <FitMatrix base={{ sql: matrixWhere!.where, parameters: matrixWhere!.countParameters }} profileVersionId={profile} profileText={profileText} params={params} ignored={ignored} />
      : <>
        <div className="pc-resultbar">{bar}{layoutToggle && <LayoutToggle value={table ? 'table' : 'list'} onChange={layout => patchPluginQuery({ layout: layout === 'table' ? 'table' : '', page: '', after: '', notice: '' })} />}</div>
        {(error || list.error || inventory.error) && <p role="alert">{error || list.error?.message || inventory.error?.message} <Btn size="sm" variant="secondary" onClick={() => void client.invalidateQueries({ queryKey: ['catalog'] })}>Retry</Btn></p>}
        {(table ? tableTotal === 0 && !railFilters : !list.isPending && !list.error && !rows.length) && empty}
        {table ? !waitForWorkspace && !!tableQuery && <NoticeTable kind={kind === 'award' ? 'award' : 'opportunity'} scope={{ sql: tableQuery.where, parameters: tableQuery.countParameters }} search={search} selection={tableSelection} hiddenColumns={tableColumns.hidden} onOpen={row => openNotice(String(row.catalogId))} onTotal={setTableTotal} /> : noticeId && wide ? <div className="pc-search-split"><div className="pc-search-list">{results}</div><NoticeView id={noticeId} layout="panel" onClose={closeNotice} onPrevious={onPrevious} onNext={onNext} position={position} /></div> : results}
      </>}

    {panel === 'filters' && <Modal title="Filters" mobileSheet onClose={() => setPanel('')} footer={<><Btn variant="ghost" disabled={!activeCount} onClick={clearAll}>Clear all</Btn><Btn onClick={() => setPanel('')}>{view === 'matrix' ? 'Show matrix' : `Show ${countText}`}</Btn></>}>
      <div className="pc-filter-sheet">
        <div className="pc-sheet-only"><label><span>Source</span>{sourceSelect}</label><label><span>Status</span>{statusSelect}</label><div className="procurement-actions">{closingChip}{shortlistChip}{extractedChip}</div></div>
        {/* Phones keep only search, Filters and Saved in the toolbar; sort and the profile live here. */}
        {available && <div className="pc-sheet-phone"><div className="pc-sheet-field"><span>Assess as</span><ProfilePicker label={false} /></div></div>}
        <p className="procurement-coverage">This page lists opportunities. Contract awards are under <a className="procurement-link" href={pluginHref('/contract-awards')} onClick={event => { event.preventDefault(); navigatePlugin('/contract-awards'); }}>Insights › Awards</a>.</p>
        {/* Everyday filters first; overlapping, historical and classification fields wait under "More filters". */}
        <PlaceFilter value={place} onChange={value => filter({ place: value })} />
        <ExcludeWordsField value={exclude} onChange={value => filter({ exclude: value })} />
        {extraFields}
        {reviewFields}
        {aiFacets}
        <div className="pc-extra-fields"><FilterSelect name="Hidden notices" value={hidden === 'exclude' ? '' : hidden} onChange={value => filter({ hidden: value })} any="Leave out hidden notices" options={[['include', 'Show hidden notices too'], ['only', 'Only hidden notices']]} /></div>
        <AdvancedMetadataFilters params={params} filter={filter} awards={kind !== 'opportunity'} />
      </div>
    </Modal>}
    {panel === 'saved' && <Modal title="Saved searches" mobileSheet onClose={() => setPanel('')}><div className="pc-saved-sheet">{savedFilterNotes({ statusScope, aiLabel, review: [...chips.filter(([keys]) => keys[0] !== 'profile').map(([, text]) => text), ...(extracted ? [EXTRACTED_TEXT[extracted]] : [])], hidden: hidden !== 'exclude' }).map(note => <p key={note} className="procurement-coverage">{note}</p>)}<SavedSearches filters={savedFilters} onApply={applySaved} initialSearchId={params.get('savedSearch') ?? undefined} /><AlertSettings /></div></Modal>}
    {noticeId && (!wide || view === 'compare' || view === 'matrix' || table) && <NoticeView id={noticeId} layout="dialog" onClose={closeNotice} onPrevious={onPrevious} onNext={onNext} position={position} />}
    {writes && evidenceIds.length > 0 && <EvidencePanel recordIds={evidenceIds} onClose={() => setEvidenceIds([])} />}
  </section>;
}
