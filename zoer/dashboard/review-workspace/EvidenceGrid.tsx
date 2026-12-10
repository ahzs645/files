import { Hint } from '../host-ui';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn, CheckboxField, Modal, Select } from '@zoer/plugin-ui/controls';
import { downloadCsvWithManifest, exportManifest, manifestNote } from '../export';
import { navigatePlugin, patchPluginQuery, pluginHref, usePluginLocation } from '../navigation';
import { REVIEW_KEY, useReviewWorkspace } from './actions';
import { useCapabilities } from '../capabilities';
import { EvidenceInspector } from './EvidenceInspector';
import { NoticeView, type NoticeTab } from '../procurement/NoticeView';
import { SearchInput } from '../../../apps/dashboard/src/components/ui/SearchInput';
import { CELL_TEXT, CELL_TONE, EVIDENCE_EXPORT_LIMIT, MAX_GRID_COLUMNS, PROBLEMS, PROBLEM_TEXT, chosenColumns, colsParam, evidenceExportHeader, evidenceExportRow, isGridField, isProblem, readGridColumns, readGridPage, readProblemCounts, type GridColumns, type GridRow, type GridScope } from './evidence-queries';
import { groupText } from './fields-queries';
import { count as n, plural, when } from '../format';
import './review.css';

const noticeHref = (id: string, tab?: string) => `/procurement?notice=${encodeURIComponent(id)}${tab ? `&tab=${tab}` : ''}`;

/**
 * Evidence cell grid: notices with a current extraction × named fact fields. Every cell names its state (never blank);
 * problem filters and their counts cover the whole catalog (or what the search and "Open only" leave). Arrow keys move
 * between cells (one tab stop); Enter opens the evidence inspector for a value, or the notice over the grid (its
 * requirements tab from the last column), so the place in the grid is kept.
 * Values are reviewed one at a time: there is no bulk accept, least of all for ungrounded or conflicting values.
 */
export function EvidenceGrid() {
  const location = usePluginLocation(), params = new URLSearchParams(location.split('?')[1]);
  const problem = isProblem(params.get('problem')) ? params.get('problem') as GridScope['problem'] : undefined;
  const after = params.get('after') || undefined, before = params.get('before') || undefined;
  const search = (params.get('q') ?? '').trim(), open = params.get('open') === '1', narrowed = !!search || open;
  const workspace = useReviewWorkspace(), available = !!workspace.data?.available, client = useQueryClient(), { writes } = useCapabilities();
  const registry = useQuery({ queryKey: [...REVIEW_KEY, 'evidence-grid', 'columns'], enabled: available, queryFn: () => readGridColumns(), staleTime: 300_000 });
  const columns = registry.data ? chosenColumns(registry.data, params.get('cols')) : [];
  const columnKey = columns.map(column => column.key).join(',');
  const field = isGridField(params.get('field'), columns) ? params.get('field') as GridScope['field'] : undefined;
  const COLUMNS = ['Opportunity', ...columns.map(column => column.label), 'Mandatory requirements'];
  const [inspect, setInspect] = useState<{ recordId: string; factId: string } | null>(null);
  const [focus, setFocus] = useState<[number, number]>([0, 0]), grid = useRef<HTMLTableElement>(null);
  const [opened, setOpened] = useState<{ id: string; tab: NoticeTab } | null>(null);
  // The box updates at once; the URL (and the queries) follow after a pause in typing.
  const [draft, setDraft] = useState(search);
  useEffect(() => { setDraft(search); }, [search]);
  useEffect(() => {
    if (draft.trim() === search) return;
    const timer = setTimeout(() => { setFocus([0, 0]); patchPluginQuery({ q: draft.trim(), after: '', before: '' }); }, 300);
    return () => clearTimeout(timer);
  }, [draft, search]);
  const [exporting, setExporting] = useState(false), [note, setNote] = useState(''), [error, setError] = useState(''), [choosing, setChoosing] = useState(false);
  const scope: GridScope = { problem, field, columns, registry: !!registry.data?.registry, search, open };
  const ready = available && registry.isSuccess;
  const counts = useQuery({ queryKey: [...REVIEW_KEY, 'evidence-grid', 'counts', field ?? '', columnKey, search, open], enabled: ready, queryFn: () => readProblemCounts(field, scope), refetchInterval: 60_000 });
  const page = useQuery({ queryKey: [...REVIEW_KEY, 'evidence-grid', 'page', problem ?? '', field ?? '', columnKey, search, open, after ?? '', before ?? ''], enabled: ready, queryFn: () => readGridPage(scope, { after, before }) });
  const label = (key: string) => columns.find(column => column.key === key)?.label ?? key;
  const filter = (values: Record<string, string>) => { setFocus([0, 0]); patchPluginQuery({ ...values, after: '', before: '' }, 'push'); };
  const count = (key: string) => Number(counts.data?.[key] ?? 0);

  if (workspace.isPending) return <p role="status" className="rw-o-muted">Checking the review workspace…</p>;
  if (!available) return <div className="rw-upgrade" role="status">{workspace.data?.reason ?? 'Update Zoer to use the review workspace.'} Saved files are under Opportunities › Files.</div>;
  if (registry.isError) return <p role="alert" className="rw-error">Could not read the field list: {registry.error.message} <button type="button" onClick={() => void registry.refetch()}>Retry</button></p>;

  const rows = page.data?.rows ?? [];
  const activate = (row: GridRow, col: number) => {
    if (col === 0) return setOpened({ id: row.id, tab: 'decision' });
    if (col === COLUMNS.length - 1) return setOpened({ id: row.id, tab: 'requirements' });
    const cell = row.cells[col - 1];
    if (cell.factId) setInspect({ recordId: row.id, factId: cell.factId });
    else setOpened({ id: row.id, tab: 'evidence' });
  };
  const onKey = (event: KeyboardEvent<HTMLTableElement>) => {
    const [r, c] = focus, last = [rows.length - 1, COLUMNS.length - 1];
    const next: Record<string, [number, number]> = { ArrowDown: [Math.min(r + 1, last[0]), c], ArrowUp: [Math.max(r - 1, 0), c], ArrowRight: [r, Math.min(c + 1, last[1])], ArrowLeft: [r, Math.max(c - 1, 0)], Home: [r, 0], End: [r, last[1]] };
    if (next[event.key]) {
      event.preventDefault(); setFocus(next[event.key]);
      grid.current?.querySelector<HTMLElement>(`[data-cell="${next[event.key].join(':')}"]`)?.focus();
    } else if ((event.key === 'Enter' || event.key === ' ') && rows[r]) { event.preventDefault(); activate(rows[r], c); }
  };
  const exportScope = async () => {
    setExporting(true); setNote(''); setError('');
    try {
      const out: GridRow[] = []; let cursor: string | undefined, more = true;
      while (more && out.length < EVIDENCE_EXPORT_LIMIT) { const chunk = await readGridPage(scope, { after: cursor }, 100); out.push(...chunk.rows); more = chunk.hasNext; cursor = chunk.rows.at(-1)?.id; if (!cursor) break; }
      const rowsOut = out.slice(0, EVIDENCE_EXPORT_LIMIT), total = problem ? count(problem) : count('total');
      const file = `procurement-evidence-${rowsOut.length}-${new Date().toISOString().slice(0, 10)}.csv`;
      const manifest = exportManifest({ file, scope: 'Notices with a current requirement extraction' + (open ? ' that are open' : '') + (search ? ` matching “${search}”` : '') + (problem ? `, filtered to ${PROBLEM_TEXT[problem].title.toLowerCase()}${field ? ` in ${label(field)}` : ''}` : ''), filters: { ...(problem ? { problem } : {}), ...(field ? { field } : {}), ...(search ? { search } : {}), ...(open ? { open: 'yes' } : {}), ...(params.get('cols') ? { columns: columnKey } : {}) }, rowsExported: rowsOut.length, totalMatching: counts.data ? total : null,
        truncationReason: more && out.length >= EVIDENCE_EXPORT_LIMIT ? `Export limit of ${EVIDENCE_EXPORT_LIMIT} notices reached; narrow the filter to export the rest.` : undefined,
        notes: ['Each field has a value, a state and its problems. Money values keep their own kind, currency and basis; nothing is converted or combined.', 'Proposed and ungrounded values are AI output awaiting review, not verified facts.', 'Not found in reviewed material is not proof the field does not exist.', ...(scope.registry ? ['Where the host has reconciled a notice, a value is the resolved one: a later addendum replaces an earlier statement, and different values at the same rank show as conflicting.'] : [])] });
      downloadCsvWithManifest(evidenceExportHeader(columns), rowsOut.map(evidenceExportRow), manifest);
      setNote(manifestNote(manifest));
    } catch (e) { setError((e as Error).message); } finally { setExporting(false); }
  };
  const total = problem ? count(problem) : count('total');
  // With a search or "Open only" a zero total means nothing matches, not that nothing was extracted.
  const catalogEmpty = !narrowed && counts.isSuccess && count('total') === 0;
  const clearNarrowing = () => { setDraft(''); setFocus([0, 0]); patchPluginQuery({ q: '', open: '', after: '', before: '' }, 'push'); };

  return <section className="rw-eg-page" aria-labelledby="rw-eg-title">
    <header className="rw-eg-head">
      <div><h1 id="rw-eg-title">Extracted facts</h1><p className="rw-o-muted">Dates, amounts and conditions the AI read from each opportunity’s notice and documents, one row per opportunity. The files themselves are in <a href={pluginHref('/files')} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); navigatePlugin('/files'); } }}>Files</a>.</p></div>
      {!catalogEmpty && !counts.isPending && <div className="procurement-actions">
        <label className="rw-eg-field"><span>Field</span><Select aria-label="Field for problem filters" presentation="dropdown" searchable={columns.length > 8} value={field ?? ''} onChange={event => filter({ field: event.target.value })}><option value="">All fields</option>{columns.map(column => <option key={column.key} value={column.key}>{column.label}</option>)}</Select></label>
        {registry.data?.registry && <Btn size="sm" variant="secondary" onClick={() => setChoosing(true)}>Columns · {columns.length}</Btn>}
        <Btn size="sm" variant="secondary" disabled={exporting || !rows.length} onClick={() => void exportScope()}>{exporting ? 'Exporting…' : 'Export CSV'}</Btn>
      </div>}
    </header>
    {counts.isPending || registry.isPending ? <p role="status" className="rw-o-muted">Loading evidence…</p> : catalogEmpty ? <div className="procurement-empty">
      <h2>No extracted facts yet</h2>
      <p>{writes ? 'Select opportunities in Browse and choose Extract requirements.' : 'Requirements have not been extracted for any opportunity in this copy.'}</p>
      <div className="procurement-actions"><Btn variant="secondary" onClick={() => navigatePlugin('/procurement')}>Open Opportunities</Btn></div>
    </div> : <>
      <div className="rw-eg-search">
        <SearchInput value={draft} onChange={setDraft} placeholder="Search by title, buyer or ID" />
        <button type="button" className="pc-chip" aria-pressed={open} onClick={() => filter({ open: open ? '' : '1' })}>Open only</button>
      </div>
      <div className="rw-eg-filters" role="group" aria-label={narrowed ? 'Field problem filters (counts cover the opportunities matching the search)' : 'Field problem filters (counts cover every opportunity with extracted facts)'}>
        <button type="button" className="pc-chip" aria-pressed={!problem} onClick={() => filter({ problem: '' })}>{narrowed ? 'All matching' : 'All extracted'} · {counts.isPending ? '…' : n(count('total'))}</button>
        {PROBLEMS.filter(key => count(key) > 0).map(key => <Hint key={key} content={PROBLEM_TEXT[key].description} action><button type="button" className="pc-chip" aria-pressed={problem === key} onClick={() => filter({ problem: problem === key ? '' : key })}>{PROBLEM_TEXT[key].title} · {n(count(key))}</button></Hint>)}
      </div>
      {counts.isError && <p role="alert" className="rw-error">Could not count field problems: {counts.error.message}. Counts are not shown as zero.</p>}
      {note && <p className="rw-o-muted" role="status">{note}</p>}
      {error && <p role="alert" className="rw-error">{error}</p>}
      {page.isError && <p role="alert" className="rw-error">Could not load the evidence grid: {page.error.message} <button type="button" onClick={() => void page.refetch()}>Retry</button></p>}
      {page.isPending ? <p role="status" className="rw-o-muted">Loading evidence…</p> : !page.isError && !rows.length ? <div className="procurement-empty">
        <h2>No opportunities match {problem ? 'this filter' : 'the search'}</h2>
        <p>{problem ? <>No {open ? 'open ' : ''}opportunity with extracted facts{search ? ` matching “${search}”` : ''} has a {PROBLEM_TEXT[problem].title.toLowerCase()} value{field ? ` in ${label(field)}` : ''}.</>
          : <>No {open ? 'open ' : ''}opportunity with extracted facts{search ? ` matches “${search}” in its title, buyer or ID` : ''}.</>}</p>
        <div className="procurement-actions">{narrowed && <Btn variant="secondary" onClick={clearNarrowing}>{search && open ? 'Clear search and Open only' : search ? 'Clear search' : 'Show closed too'}</Btn>}{(problem || field) && <Btn variant="secondary" onClick={() => filter({ problem: '', field: '' })}>Clear filters</Btn>}<Btn variant="secondary" onClick={() => navigatePlugin('/procurement')}>Open Browse</Btn></div>
      </div> : !page.isError && <>
      <div className="rw-o-scroll" role="region" aria-label="Extracted facts, scrolls horizontally" tabIndex={-1}>
        <table ref={grid} role="grid" className="rw-eg" aria-label="Extracted facts by opportunity" aria-rowcount={total + 1} onKeyDown={onKey}>
          <thead><tr role="row">{COLUMNS.map((name, c) => <th key={`${c}:${name}`} role="columnheader" scope="col" data-active={field && columns[c - 1]?.key === field || undefined}>{name}</th>)}</tr></thead>
          <tbody>{rows.map((row, r) => <tr key={row.id} role="row">
            {COLUMNS.map((_, c) => {
              const tab = focus[0] === r && focus[1] === c ? 0 : -1, key = `${r}:${c}`, focusHere = () => setFocus([r, c]);
              if (c === 0) return <th key={c} role="rowheader" scope="row" tabIndex={tab} data-cell={key} onFocus={focusHere} onClick={() => activate(row, c)}>
                <a href={pluginHref(noticeHref(row.id))} tabIndex={-1} onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey) event.stopPropagation(); else event.preventDefault(); }}>{row.title || 'Untitled opportunity'}</a>
                <small>{row.buyer || 'Buyer not provided'}{row.extractedAt ? ` · extracted ${when(row.extractedAt)}` : ''}</small>
              </th>;
              if (c === COLUMNS.length - 1) return <td key={c} role="gridcell" data-label={COLUMNS[c]} tabIndex={tab} data-cell={key} onFocus={focusHere} onClick={() => activate(row, c)} aria-label={`${row.title}: ${row.mandatory} mandatory requirements, ${row.unreviewed} not reviewed. Open requirements.`}>
                <span className="rw-eg-value">{n(row.mandatory)} mandatory</span>
                <small>{row.mandatory ? `${n(row.unreviewed)} not reviewed${row.ungrounded ? ` · ${n(row.ungrounded)} ungrounded` : ''}` : 'None extracted · not proof there are none'}</small>
              </td>;
              const cell = row.cells[c - 1], extra = problem && cell.problems.has(problem) && cell.state !== problem ? PROBLEM_TEXT[problem].title : '';
              return <td key={c} role="gridcell" data-label={COLUMNS[c]} tabIndex={tab} data-cell={key} data-match={(problem && cell.problems.has(problem)) || undefined} onFocus={focusHere} onClick={() => activate(row, c)}
                aria-label={`${label(cell.field)}: ${cell.value}. ${CELL_TEXT[cell.state]}${extra ? `; ${extra}` : ''}. ${cell.factId ? 'Open evidence inspector.' : 'Open the notice evidence.'}`}>
                {/* A quiet dash; the cell's accessible name and the tooltip still say "Not found in reviewed material". */}
                {cell.state === 'not_found' && !cell.factId || cell.display.text === CELL_TEXT.not_found ? <Hint content={PROBLEM_TEXT.not_found.description}><span className="rw-eg-value rw-eg-quiet rw-eg-missing" aria-hidden="true">—</span></Hint>
                  : <Hint content={cellTip(cell.display)}><span className="rw-eg-value">{cell.display.text}</span></Hint>}
                {cell.display.detail && <small className="rw-eg-detail">{cell.display.detail}</small>}
                <span className="rw-eg-badges">{showStateChip(cell) && <span className="rw-chip" data-tone={CELL_TONE[cell.state]}><b>{CELL_TEXT[cell.state]}</b></span>}{extra && <span className="rw-chip" data-tone="needs_information"><b>{extra}</b></span>}{cell.lots > 1 && <small>{cell.lots} lots</small>}</span>
              </td>;
            })}
          </tr>)}</tbody>
        </table>
      </div>
      {(page.data?.hasPrevious || page.data?.hasNext) && <nav className="pc-pager" aria-label="Extracted facts pages">
        <Btn size="sm" variant="secondary" disabled={!page.data?.hasPrevious || page.isFetching} onClick={() => { setFocus([0, 0]); patchPluginQuery({ before: rows[0]?.id ?? '', after: '' }, 'push'); }}>Previous</Btn>
        <span>{n(rows.length)} of {counts.data ? plural(total, 'opportunity', 'opportunities') : '…'}</span>
        <Btn size="sm" variant="secondary" disabled={!page.data?.hasNext || page.isFetching} onClick={() => { setFocus([0, 0]); patchPluginQuery({ after: rows.at(-1)?.id ?? '', before: '' }, 'push'); }}>Next</Btn>
      </nav>}
    </>}
    </>}
    {choosing && registry.data && <ColumnChooser columns={registry.data} chosen={columns.map(column => column.key)} onClose={() => setChoosing(false)}
      onApply={keys => { setChoosing(false); setFocus([0, 0]); const cols = colsParam(registry.data!, keys); patchPluginQuery({ cols, after: '', before: '', ...(field && !keys.includes(field) ? { field: '' } : {}) }, 'push'); }} />}
    {opened && <NoticeView id={opened.id} layout="dialog" initialTab={opened.tab} backLabel="Back to extracted facts" onClose={() => setOpened(null)} />}
    {inspect && <EvidenceInspector recordId={inspect.recordId} target={{ type: 'fact', id: inspect.factId }} onClose={() => { setInspect(null); void client.invalidateQueries({ queryKey: [...REVIEW_KEY, 'evidence-grid'] }); }} />}
  </section>;
}

/** Tooltip for a value: its caveats (zone basis, "time not stated") and the source's own wording, when they add something. */
const cellTip = (display: GridRow['cells'][number]['display']) => [display.tip, display.raw && display.raw !== display.text ? `Source text: ${display.raw}` : ''].filter(Boolean).join(' · ') || undefined;

/**
 * A state chip only where it adds something: "Proposed" is every unreviewed value (the summary says so), and a
 * conflicting or absent value already says it in its text.
 */
const showStateChip = (cell: GridRow['cells'][number]) => cell.state !== 'proposed' && cell.display.text !== CELL_TEXT[cell.state] && cell.display.text !== CELL_TEXT.not_found
  && !(cell.state === 'conflicting' && cell.display.text === 'Sources disagree');

/** Which registered fields the grid shows: the original fields first; up to MAX_GRID_COLUMNS in all. */
function ColumnChooser({ columns, chosen, onClose, onApply }: { columns: GridColumns; chosen: string[]; onClose(): void; onApply(keys: string[]): void }) {
  const [picked, setPicked] = useState(() => new Set(chosen));
  const groups = new Map<string, typeof columns.available>();
  for (const column of columns.available) groups.set(groupText(column.groupKey), [...(groups.get(groupText(column.groupKey)) ?? []), column]);
  const full = picked.size >= MAX_GRID_COLUMNS;
  const toggle = (key: string, on: boolean) => setPicked(current => { const next = new Set(current); if (on) next.add(key); else next.delete(key); return next; });
  return <Modal title="Grid columns" mobileSheet onClose={onClose} footer={<div className="rw-actions">
    <Btn variant="ghost" onClick={() => setPicked(new Set(columns.defaults.map(column => column.key)))}>Default columns</Btn>
    <Btn variant="secondary" onClick={onClose}>Cancel</Btn>
    <Btn disabled={!picked.size} onClick={() => onApply(columns.available.map(column => column.key).filter(key => picked.has(key)))}>Show {picked.size} {picked.size === 1 ? 'field' : 'fields'}</Btn>
  </div>}>
    <p className="rw-note rw-eg-columns-intro">Registered fields. By default the grid shows the closing date and the fields found in the most opportunities. Up to {MAX_GRID_COLUMNS} at once.</p>
    {[...groups].map(([group, items]) => <fieldset key={group} className="rw-eg-columns"><legend>{group}</legend>
      {items.map(column => <CheckboxField key={column.key} label={column.label} description={column.valueRows ? `${n(column.valueRows)} with a value` : 'No resolved values yet'} checked={picked.has(column.key)} disabled={!picked.has(column.key) && full} onChange={checked => toggle(column.key, checked)} />)}
    </fieldset>)}
  </Modal>;
}
