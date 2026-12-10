import { FIELD_GROUPS, MONEY_BASIS_LABELS, MONEY_KIND_LABELS, isLegacyFieldKey, renderValue, type FieldConfig, type FieldDefLike, type MoneyBasis, type MoneyKind, type RenderState, type ValueType } from '@bcbid/procurement-core';
import { sql } from '../procurement/display';
import { json, placeholders } from './queries';
import { and, recordColumns, type Fragment } from './queue';
import { listedOpenSql } from '../procurement/lifecycle';
import { money, when } from '../format';
import { portalText, valueLine } from './fields-queries';

/**
 * Evidence cell grid (INTERFACE-SPEC §2 Evidence): rows are notices with a current extraction, columns are fields.
 * A cell's state is derived here in JS; each problem filter has an SQL twin with the same meaning, applied to
 * the whole catalog (never the loaded page). Both are tested against each other on the host's real SQL reader.
 *
 * Columns come from the field registry when the catalog has one (schema v3): the eight original fields plus every
 * registered field with a resolved value somewhere, or the reader's own choice. A notice the host has reconciled
 * (it has `procurement_field_values` rows) shows those values, rendered with core `renderValue`; any other notice
 * keeps the fact-based cells below. Without a registry the grid is exactly the original fact grid.
 */
export const GRID_FIELDS = ['closing_date', 'budget', 'estimated_value', 'insurance_limit', 'bid_security', 'contract_duration', 'questions_deadline', 'site_visit'] as const;
/** A column key: one of GRID_FIELDS, or any registry key. */
export type GridField = string;
export const FIELD_TEXT: Record<string, string> = {
  closing_date: 'Closing date', budget: 'Buyer budget', estimated_value: 'Estimated value', insurance_limit: 'Insurance limit', bid_security: 'Bid security',
  contract_duration: 'Contract duration', questions_deadline: 'Questions deadline', site_visit: 'Site visit',
};
export const GRID_PAGE = 50;
/** One grid column. `def` is the registry definition (null without a registry); the label keeps the original wording for the eight original fields. */
export interface GridColumn { key: string; label: string; def: FieldDefLike | null; groupKey?: string | null }
export const LEGACY_COLUMNS: GridColumn[] = GRID_FIELDS.map(key => ({ key, label: FIELD_TEXT[key]!, def: null }));
/** A reader may show up to this many field columns (keeps every filter statement under the bridge's 10,000-character limit). */
export const MAX_GRID_COLUMNS = 24;
/** How many columns the grid shows before the reader picks: enough to compare, few enough to read. */
export const DEFAULT_GRID_COLUMNS = 12;

export const CELL_STATES = ['proposed', 'accepted', 'corrected', 'rejected', 'needs_clarification', 'outdated', 'ungrounded', 'not_reviewed', 'not_found', 'conflicting', 'not_applicable'] as const;
export type CellState = typeof CELL_STATES[number];
export const CELL_TEXT: Record<CellState, string> = {
  proposed: 'Proposed', accepted: 'Accepted', corrected: 'Corrected', rejected: 'Rejected', needs_clarification: 'Needs clarification', outdated: 'Outdated',
  ungrounded: 'Ungrounded', not_reviewed: 'Material not reviewed', not_found: 'Not found in reviewed material', conflicting: 'Conflicting', not_applicable: 'Not applicable',
};
/** Tone per state (grey unknown, amber needs information, green human-accepted, red rejected/conflict, violet stale). */
export const CELL_TONE: Record<CellState, 'supported' | 'needs_information' | 'blocker' | 'stale' | 'neutral'> = {
  proposed: 'neutral', accepted: 'supported', corrected: 'supported', rejected: 'blocker', needs_clarification: 'needs_information', outdated: 'stale',
  ungrounded: 'needs_information', not_reviewed: 'neutral', not_found: 'neutral', conflicting: 'blocker', not_applicable: 'neutral',
};

/** Global field-problem filters. Each is "the notice has at least one cell (in scope) with this problem". */
export const PROBLEMS = ['ungrounded', 'conflicting', 'not_found', 'unreviewed', 'not_reviewed', 'needs_clarification', 'rejected', 'outdated'] as const;
export type Problem = typeof PROBLEMS[number];
export const PROBLEM_TEXT: Record<Problem, { title: string; description: string }> = {
  ungrounded: { title: 'Ungrounded', description: 'A stated value whose quote was not found in the source text, not yet reviewed.' },
  conflicting: { title: 'Conflicting', description: 'More than one distinct stated value for the same field and lot (rejected values excluded).' },
  not_found: { title: 'Not found', description: 'Not found in reviewed material. This is not proof the field does not exist.' },
  unreviewed: { title: 'Awaiting review', description: 'A grounded proposed value with no reviewer decision yet.' },
  not_reviewed: { title: 'Material not reviewed', description: 'The extraction reported that the relevant material was not reviewed.' },
  needs_clarification: { title: 'Needs clarification', description: 'A reviewer asked for clarification.' },
  rejected: { title: 'Rejected', description: 'A reviewer rejected an extracted value.' },
  outdated: { title: 'Outdated', description: 'A file changed or arrived after these values were extracted; re-extract and reconfirm.' },
};

export interface FactRow { id: string; recordId: string; lotId: string | null; fieldKey: string; semanticType: string; status: string; value: unknown; grounding: string; reviewState: string | null; reviewValue: unknown }
/** `value` is the full one-line text (export, screen readers); `display` is what the grid shows: a readable value with its caveats as secondary text and the source's own wording in `raw`. */
export interface CellDisplay { text: string; detail: string; raw?: string; /** Caveats for the tooltip only (time zone basis, "time not stated"). */ tip?: string }
export interface Cell { field: GridField; state: CellState; value: string; display: CellDisplay; factId: string | null; problems: Set<Problem>; lots: number; count: number }
/** One `procurement_field_values` row as the grid needs it. */
export interface FieldValueCell { fieldKey: string; lotId: string; state: string; value: unknown; valueType: ValueType | null; winningFactId: string | null; portalValue: string | null; discrepancy: string | null }

const CLAIMS = new Set(['stated', 'explicitly_absent']);
const sqlText = (value: unknown) => value === null || value === undefined ? '' : String(value);
/** Comparable value (mirrors VALUE_KEY_SQL): money by bounds + currency, everything else by its raw text, lower-cased. */
export function valueKey(semanticType: string, value: unknown): string {
  const v: any = value;
  if (semanticType.startsWith('money:')) return `${sqlText(v?.lower)}|${sqlText(v?.upper)}|${String(v?.currency ?? '').toUpperCase()}`;
  const raw = v && typeof v === 'object' && !Array.isArray(v) && v.raw !== undefined && v.raw !== null ? v.raw : v;
  return (raw === null || raw === undefined ? '' : typeof raw === 'object' ? JSON.stringify(raw) : String(raw)).toLowerCase();
}
const VALUE_KEY_SQL = "CASE WHEN f.semantic_type LIKE 'money:%' THEN coalesce(json_extract(f.value,'$.lower'),'')||'|'||coalesce(json_extract(f.value,'$.upper'),'')||'|'||upper(coalesce(json_extract(f.value,'$.currency'),'')) ELSE lower(coalesce(json_extract(f.value,'$.raw'),json_extract(f.value,'$'),'')) END";

/**
 * Problems present in one cell (same semantics as `problemSql`). `values` is the cell's resolved field values when the
 * notice has been reconciled (any `procurement_field_values` row), else undefined: then conflicts and "not found" come
 * from the resolved values (an addendum that supersedes a base document is not a conflict), the rest from the facts.
 */
export function cellProblems(facts: FactRow[], runStale: boolean, values?: FieldValueCell[]): Set<Problem> {
  const out = new Set<Problem>();
  if (runStale) out.add('outdated');
  const perLot = new Map<string, Set<string>>();
  for (const f of facts) {
    if (f.status === 'conflicting') out.add('conflicting');
    if (f.status === 'stated' && f.reviewState !== 'rejected') { const lot = f.lotId ?? ''; perLot.set(lot, (perLot.get(lot) ?? new Set()).add(valueKey(f.semanticType, f.value))); }
    if (CLAIMS.has(f.status) && !f.reviewState) out.add(f.grounding === 'unverified' ? 'ungrounded' : 'unreviewed');
    if (f.status === 'not_reviewed') out.add('not_reviewed');
    if (f.reviewState === 'rejected') out.add('rejected');
    if (f.reviewState === 'needs_clarification') out.add('needs_clarification');
  }
  if (values) {
    if (values.some(v => v.state === 'conflicting')) out.add('conflicting');
    if (!values.some(v => v.state !== 'not_found')) out.add('not_found');
    return out;
  }
  if ([...perLot.values()].some(set => set.size > 1)) out.add('conflicting');
  if (facts.every(f => f.status === 'not_found_in_reviewed_material')) out.add('not_found');
  return out;
}

/**
 * Plain text for a fact value (CSV export, Compare, tooltips): `factDisplay` text with its caveat after " · ", so
 * money reads the same everywhere ("$6,000,000 · Currency and basis not stated"). Nothing is converted or merged.
 */
export function formatFactValue(semanticType: string, value: unknown): string {
  const v: any = value;
  if (v === null || v === undefined || v === '') return 'Value not recorded';
  if (semanticType.startsWith('money:') && typeof v === 'object') { const display = factDisplay(semanticType, v); return display.detail ? `${display.text} · ${display.detail}` : display.text; }
  if (typeof v === 'object') return v.raw ? `${v.raw}${v.precision === 'date' ? ' (date only)' : v.precision === 'unknown' ? ' (unrecognized date)' : ''}` : JSON.stringify(v);
  return String(v);
}

const OWN_KINDS = ['buyer_budget', 'buyer_estimated_value', 'insurance_limit', 'bid_security'];
const amount = (value: number, currency: string | null) => currency && currency !== 'CAD' ? `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}` : money(value);
const dayText = (raw: string): string | null => {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  const date = iso ? new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3], 12)) : new Date(raw);
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', ...(iso ? { timeZone: 'UTC' } : {}) }) : null;
};
/**
 * Grid text for a fact value: "$6,000,000" with "Currency and basis not stated" as secondary text, never
 * "Currency not stated 6,000,000 · basis not stated". A missing currency is shown with the plugin's default "$" only
 * together with that caveat; another stated currency keeps its code. Dates read in the app's format, the source's own
 * wording kept in `raw`. Nothing is converted or merged.
 */
export function factDisplay(semanticType: string, value: unknown): CellDisplay {
  const v: any = value;
  if (semanticType.startsWith('money:') && v && typeof v === 'object') {
    const lower = typeof v.lower === 'number' && Number.isFinite(v.lower) ? v.lower : null, upper = typeof v.upper === 'number' && Number.isFinite(v.upper) ? v.upper : null;
    if (lower === null && upper === null) return { text: v.raw ? String(v.raw) : 'Amount not stated', detail: '' };
    const currency = v.currency ? String(v.currency).toUpperCase() : null, kind = semanticType.slice(6);
    const text = lower !== null && upper !== null && lower !== upper ? `${amount(lower, currency)}–${amount(upper, currency)}` : amount((lower ?? upper)!, currency);
    const basis = v.basis && v.basis !== 'unknown' ? MONEY_BASIS_LABELS[v.basis as MoneyBasis] : null;
    const missing = [!currency && 'currency', !basis && 'basis'].filter(Boolean) as string[];
    const detail = [missing.length ? `${missing.join(' and ').replace(/^./, c => c.toUpperCase())} not stated` : '', basis === MONEY_BASIS_LABELS.total_contract ? 'Total contract' : '',
      !OWN_KINDS.includes(kind) && MONEY_KIND_LABELS[kind as MoneyKind] ? MONEY_KIND_LABELS[kind as MoneyKind] : ''].filter(Boolean).join(' · ');
    return { text: basis && basis !== MONEY_BASIS_LABELS.total_contract ? `${text} ${basis}` : text, detail, ...(v.raw ? { raw: String(v.raw) } : {}) };
  }
  if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.raw === 'string' && v.raw) {
    const raw = v.raw;
    if (v.precision === 'date') { const day = dayText(raw); return day ? { text: day, detail: '', raw } : { text: raw, detail: 'Date only', raw }; }
    if (v.precision === 'instant') { const at = when(raw, new Date(), ''); return at ? { text: at, detail: '', raw } : { text: raw, detail: '', raw }; }
    if (v.precision === 'unknown') return { text: raw, detail: 'Not a recognized date', raw };
  }
  return { text: formatFactValue(semanticType, value), detail: '' };
}

/** One cell: a primary state plus every problem, the representative fact the inspector opens, and never a blank value. */
export function deriveCell(field: GridField, facts: FactRow[], runStale: boolean, values?: FieldValueCell[], column?: GridColumn): Cell {
  if (values) return valueCell(column ?? { key: field, label: FIELD_TEXT[field] ?? field, def: null }, facts, values, runStale);
  const problems = cellProblems(facts, runStale), lots = new Set(facts.map(f => f.lotId ?? '')).size;
  const rank = (f: FactRow) => (f.reviewState === 'rejected' ? 4 : 0) + (f.reviewState === 'accepted' || f.reviewState === 'corrected' ? 0 : 1) + (f.lotId ? 2 : 0);
  const rep = [...facts].sort((a, b) => rank(a) - rank(b))[0] ?? null;
  const base = { field, problems, lots, count: facts.length, factId: rep?.id ?? null };
  if (!rep) return { ...base, state: runStale ? 'outdated' : 'not_found', value: CELL_TEXT.not_found, display: { text: CELL_TEXT.not_found, detail: '' } };
  // A correction may be a `{value, status?}` patch (write-actions.ts `review.append`, as EvidenceInspector.tsx
  // sends it) or the bare replacement value itself; effectiveFact() in notice-queries.ts accepts either shape
  // and so must this, or a patch-shaped correction shows as raw JSON instead of its formatted value.
  const reviewValue = rep.reviewValue as any;
  const isPatch = reviewValue && typeof reviewValue === 'object' && !Array.isArray(reviewValue) && Object.keys(reviewValue).every(key => key === 'value' || key === 'status');
  const shown = rep.reviewState !== 'corrected' || reviewValue == null ? rep.value : isPatch ? (('value' in reviewValue) ? reviewValue.value : rep.value) : reviewValue;
  const status = rep.reviewState === 'corrected' && isPatch && reviewValue.status !== undefined ? reviewValue.status : rep.status;
  const value = status === 'not_found_in_reviewed_material' ? CELL_TEXT.not_found : status === 'not_reviewed' ? CELL_TEXT.not_reviewed : status === 'not_applicable' ? CELL_TEXT.not_applicable
    : status === 'explicitly_absent' && rep.reviewState !== 'corrected' ? `Stated as none${shown && typeof shown === 'object' && (shown as any).raw ? `: ${(shown as any).raw}` : ''}`
    : status === 'conflicting' ? 'Conflicting values in source' : null;
  const display = value === null ? factDisplay(rep.semanticType, shown) : { text: value, detail: '' };
  const full = value ?? formatFactValue(rep.semanticType, shown);
  const conflictText = problems.has('conflicting') ? `${new Set(facts.filter(f => f.status === 'stated' && f.reviewState !== 'rejected').map(f => valueKey(f.semanticType, f.value))).size || 'Several'} different values` : '';
  const state: CellState = problems.has('outdated') ? 'outdated' : problems.has('conflicting') ? 'conflicting'
    : rep.reviewState === 'accepted' || rep.reviewState === 'corrected' || rep.reviewState === 'rejected' || rep.reviewState === 'needs_clarification' ? rep.reviewState
    : rep.status === 'not_applicable' ? 'not_applicable' : rep.status === 'not_found_in_reviewed_material' ? 'not_found' : rep.status === 'not_reviewed' ? 'not_reviewed'
    : rep.grounding === 'unverified' ? 'ungrounded' : 'proposed';
  const conflicting = !!conflictText && state === 'conflicting', distinct = conflictText.split(' ')[0];
  return { ...base, state, value: conflicting ? `${conflictText} · e.g. ${full}` : full,
    display: conflicting ? { ...display, text: `${distinct} values, e.g. ${display.text}` } : display };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/**
 * A registry date as people read it: "2027-03-31 14:00" → "Mar 31, 2027 · 2:00 PM", "2027-03-31" → "Mar 31, 2027",
 * "until 2027-03-31" → "Until Mar 31, 2027". The wall-clock text is the source's own (core `renderValue` already put it
 * in its zone), so nothing is converted; anything else is returned as null and shown as it was.
 */
export function humanDateText(text: string): string | null {
  const m = /^(until )?(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?( UTC)?$/.exec(text.trim());
  if (!m) return null;
  const month = MONTHS[Number(m[3]) - 1], day = Number(m[4]);
  if (!month || day < 1 || day > 31) return null;
  const date = `${month} ${day}, ${m[2]}`;
  const hour = m[5] === undefined ? null : Number(m[5]), time = hour === null ? '' : ` · ${hour % 12 || 12}:${m[6]} ${hour < 12 ? 'AM' : 'PM'}${m[7] ? ' UTC' : ''}`;
  return `${m[1] ? 'Until ' : ''}${date}${time}`;
}

/**
 * A cell of a reconciled notice: the resolved value (lot '' first), rendered with core `renderValue`; the inspector
 * opens the winning fact. A field the documents never stated falls back to the fact-based wording ("Material not
 * reviewed", "Not found…"), with the listing's own value as detail when the source states it.
 */
function valueCell(column: GridColumn, facts: FactRow[], values: FieldValueCell[], runStale: boolean): Cell {
  const problems = cellProblems(facts, runStale, values), lots = new Set(values.map(v => v.lotId)).size;
  const primary = values.find(v => v.lotId === '' && v.state !== 'not_found') ?? values.find(v => v.state !== 'not_found') ?? null;
  const listing = values.find(v => v.lotId === '' && v.portalValue)?.portalValue ?? null;
  if (!primary) {
    const legacy = deriveCell(column.key, facts, runStale);
    const state: CellState = problems.has('outdated') ? 'outdated' : legacy.state === 'conflicting' && !problems.has('conflicting') ? 'not_found' : legacy.state;
    const detail = [legacy.display.detail, listing ? `Listing: ${portalText(listing)}` : ''].filter(Boolean).join(' · ');
    return { ...legacy, state, problems, lots: Math.max(lots, legacy.lots), display: { ...legacy.display, detail } };
  }
  const winner = facts.find(f => f.id === primary.winningFactId) ?? null;
  const def: FieldDefLike = column.def ?? { key: column.key, label: column.label, valueType: primary.valueType ?? 'text' };
  const rendered = renderValue(def, primary.value, primary.state as RenderState, primary.valueType);
  // The notice page's wording: one phrase per state ("Stated as not provided", "Sources disagree"), no repeated detail.
  const line = valueLine({ state: primary.state as RenderState, rendered, superseded: 0 });
  const listed = primary.discrepancy === 'differs' ? `Listing says ${portalText(primary.portalValue) ?? 'something else'}` : '';
  // Dates read as "Mar 31, 2027"; their zone basis ("America/Vancouver (zone assumed)", "time not stated") is kept for
  // the tooltip and the export, not repeated under every cell.
  const date = (def.valueType === 'date' || primary.valueType === 'date') ? humanDateText(line.text) : null;
  const detail = [line.note, listed].filter(Boolean).join(' · ');
  const review = winner?.reviewState;
  const state: CellState = problems.has('outdated') ? 'outdated' : problems.has('conflicting') ? 'conflicting'
    : review === 'accepted' || review === 'corrected' || review === 'needs_clarification' ? review : winner?.grounding === 'unverified' ? 'ungrounded' : 'proposed';
  const raw = rendered.raw && rendered.raw !== line.text ? { raw: rendered.raw } : {};
  return { field: column.key, problems, lots, count: facts.length, factId: primary.winningFactId ?? facts[0]?.id ?? null, state,
    value: detail ? `${line.text} · ${detail}` : line.text,
    display: date ? { text: date, detail: listed, ...raw, ...(line.note ? { tip: line.note } : {}) } : { text: line.text, detail, ...raw } };
}

// ---- SQL ---------------------------------------------------------------------------------------------------------

const quoted = (fields: readonly string[]) => fields.map(field => `'${field.replace(/'/g, "''")}'`).join(',');
/** Is `value` one of `columns` (the original fields by default)? */
export const isGridField = (value: unknown, columns: readonly GridColumn[] = LEGACY_COLUMNS): value is GridField => typeof value === 'string' && columns.some(column => column.key === value);
/** A fact's field: the registry key when the catalog has one (v2 facts outside the original keys are stored as `other`). */
const factKey = (registry: boolean) => registry ? 'coalesce(f.field_def,f.field_key)' : 'f.field_key';
const CURRENT_FACTS = (fields: readonly string[], registry = false) => `SELECT f.record_id FROM procurement_facts f JOIN procurement_stage_runs s ON s.id=f.stage_run_id WHERE s.stage='extract' AND s.is_current=1 AND ${factKey(registry)} IN (${quoted(fields)})`;
/** Notices the host has reconciled into resolved field values. */
const RECONCILED = 'SELECT record_id FROM procurement_field_values';
const REVIEWED = (state?: string) => `SELECT target_id FROM procurement_review_state WHERE target_type='fact'${state ? ` AND state='${state}'` : ''}`;
/** Notices with a current extraction (the grid's row set). */
export const EXTRACTED = (alias = 'r') => `${recordColumns(alias).id} IN (SELECT record_id FROM procurement_stage_runs WHERE stage='extract' AND is_current=1)`;

/**
 * Records whose current extraction is outdated: marked stale, or a readable downloaded file whose current
 * version had no extraction when that run started (a file changed or arrived after the values were read).
 * The host flags stale assessments, not stage runs, so the file comparison carries this state. Files are compared by
 * content: a second copy of an extracted file (same SHA-256 under another name) is read once and is not outdated.
 */
// Start from the few extracted notices and use documents_record: joining from the stage runs let SQLite scan
// every saved document and read its whole text (1.7 s on the live catalog, against 2 ms this way).
const OUTDATED_RECORDS = "SELECT s.record_id FROM procurement_stage_runs s WHERE s.stage='extract' AND s.is_current=1 AND s.quality='stale' UNION SELECT d.record_id FROM documents d WHERE d.record_id IN (SELECT record_id FROM procurement_stage_runs WHERE stage='extract' AND is_current=1) AND d.status='downloaded' AND length(d.text)>0 AND NOT EXISTS (SELECT e.id FROM procurement_extractions e WHERE e.record_id=d.record_id AND e.sha256=d.sha256 AND e.created_at<=(SELECT max(s.started_at) FROM procurement_stage_runs s WHERE s.record_id=d.record_id AND s.stage='extract' AND s.is_current=1))";

/** Which columns and whether the catalog has a field registry; the defaults are the original fields without one. */
export interface ColumnScope { columns?: readonly GridColumn[]; registry?: boolean }
const scopeKeys = (scope: ColumnScope) => (scope.columns ?? LEGACY_COLUMNS).map(column => column.key);

/** Record-level SQL twin of `cellProblems` over one field (or every grid column). No parameters. */
export function problemSql(problem: Problem, field?: GridField, alias = 'r', scope: ColumnScope = {}): string {
  const id = recordColumns(alias).id, registry = !!scope.registry, fields = field ? [field] : scopeKeys(scope), facts = CURRENT_FACTS(fields, registry), key = factKey(registry);
  const distinctValues = `${id} IN (${facts} AND f.status='stated' AND f.id NOT IN (${REVIEWED('rejected')}) GROUP BY f.record_id, ${key}, coalesce(f.lot_id,'') HAVING count(DISTINCT ${VALUE_KEY_SQL})>1)`;
  const missing = `${id} NOT IN (${facts} AND f.status<>'not_found_in_reviewed_material' GROUP BY f.record_id HAVING count(DISTINCT ${key})=${fields.length})`;
  if (registry && problem === 'conflicting') return `CASE WHEN ${id} IN (SELECT record_id FROM procurement_field_values WHERE state='conflicting' AND field_def IN (${quoted(fields)})) OR ${id} IN (${facts} AND f.status='conflicting') THEN 1 WHEN ${id} IN (${RECONCILED}) THEN 0 WHEN ${distinctValues} THEN 1 ELSE 0 END=1`;
  if (registry && problem === 'not_found') return `CASE WHEN ${id} IN (${RECONCILED}) THEN CASE WHEN ${id} IN (SELECT record_id FROM procurement_field_values WHERE field_def IN (${quoted(fields)}) AND state<>'not_found' GROUP BY record_id HAVING count(DISTINCT field_def)=${fields.length}) THEN 0 ELSE 1 END WHEN ${missing} THEN 1 ELSE 0 END=1`;
  switch (problem) {
    case 'ungrounded': return `${id} IN (${facts} AND f.status IN ('stated','explicitly_absent') AND f.grounding='unverified' AND f.id NOT IN (${REVIEWED()}))`;
    case 'unreviewed': return `${id} IN (${facts} AND f.status IN ('stated','explicitly_absent') AND f.grounding<>'unverified' AND f.id NOT IN (${REVIEWED()}))`;
    case 'not_reviewed': return `${id} IN (${facts} AND f.status='not_reviewed')`;
    case 'rejected': return `${id} IN (${facts} AND f.id IN (${REVIEWED('rejected')}))`;
    case 'needs_clarification': return `${id} IN (${facts} AND f.id IN (${REVIEWED('needs_clarification')}))`;
    case 'outdated': return `${id} IN (${OUTDATED_RECORDS})`;
    case 'conflicting': return `CASE WHEN ${id} IN (${facts} AND f.status='conflicting') OR ${distinctValues} THEN 1 ELSE 0 END=1`;
    case 'not_found': return missing;
  }
}
export const isProblem = (value: unknown): value is Problem => PROBLEMS.includes(value as Problem);

/** Narrowing the grid by text and status; it applies to the rows, the problem counts and the export alike. */
export interface GridFilter { search?: string; open?: boolean; asOf?: number }
export interface GridScope extends ColumnScope, GridFilter { problem?: Problem; field?: GridField }
export const gridWhere = (scope: GridScope, alias = 'r') => [EXTRACTED(alias), scope.problem ? problemSql(scope.problem, scope.field, alias, scope) : ''].filter(Boolean).join(' AND ');
const SEARCH_WORDS = 6;
/**
 * The search and "Open only" toggle as one parameterised condition, or null when neither is set (the grid's SQL is then
 * unchanged). Every word must appear in the title, the buyer or the id; "open" is the listing's own lifecycle rule.
 */
export function gridFilterSql(filter: GridFilter, alias = 'r'): Fragment | null {
  const c = recordColumns(alias), words = (filter.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, SEARCH_WORDS);
  const parts: Fragment[] = words.map(word => {
    const like = `%${word.replace(/[\\%_]/g, ch => `\\${ch}`)}%`;
    return { sql: `CASE WHEN ${c.title} LIKE ? ESCAPE '\\' OR ${c.buyer} LIKE ? ESCAPE '\\' OR ${c.id} LIKE ? ESCAPE '\\' THEN 1 ELSE 0 END=1`, parameters: [like, like, like] };
  });
  if (filter.open) parts.push(listedOpenSql(filter.asOf ?? Date.now(), alias));
  return parts.length ? and(...parts) : null;
}

/** Global counts: all extracted notices plus notices per problem, for the field in scope (or every column). */
export function problemCountsSql(field?: GridField, scope: ColumnScope = {}): string {
  return `SELECT count(*) AS total, ${PROBLEMS.map(problem => `sum(CASE WHEN ${problemSql(problem, field, 'r', scope)} THEN 1 ELSE 0 END) AS ${problem}`).join(', ')} FROM records r WHERE ${EXTRACTED()}`;
}
/** The same counts as one statement, or one per problem when many columns would pass the bridge's 10,000-character limit. */
export function problemCountStatements(field?: GridField, scope: ColumnScope = {}, filter: Fragment | null = null): string[] {
  const narrowed = filter ? ` AND ${filter.sql}` : '';
  const one = problemCountsSql(field, scope) + narrowed;
  if (one.length < 9_500) return [one];
  return [`SELECT count(*) AS total FROM records r WHERE ${EXTRACTED()}${narrowed}`, ...PROBLEMS.map(problem => `SELECT sum(CASE WHEN ${problemSql(problem, field, 'r', scope)} THEN 1 ELSE 0 END) AS ${problem} FROM records r WHERE ${EXTRACTED()}${narrowed}`)];
}
/** Counts per problem; with a search or "Open only" they cover the narrowed set, so a chip never promises hidden rows. */
export async function readProblemCounts(field?: GridField, scope: ColumnScope & GridFilter = {}, read: typeof sql = sql): Promise<Record<string, unknown>> {
  const filter = gridFilterSql(scope);
  const rows = await Promise.all(problemCountStatements(field, scope, filter).map(statement => filter ? read(statement, filter.parameters) : read(statement)));
  return Object.assign({}, ...rows.map(result => result[0] ?? {}));
}

export type Cursor = { after?: string; before?: string };
/** Keyset page by record id (stable order). `before` reads backwards and is reversed. Fetches one extra row to detect more. */
export function gridPageSql(scope: GridScope, cursor: Cursor, size = GRID_PAGE): Fragment {
  const r = recordColumns('r'), where = gridWhere(scope), back = !!cursor.before && !cursor.after, filter = gridFilterSql(scope);
  const key = cursor.after ?? cursor.before;
  return {
    sql: `SELECT r.id, ${r.title} AS title, ${r.buyer} AS buyer, CASE WHEN r.id IN (${OUTDATED_RECORDS}) THEN 1 ELSE 0 END AS staleRuns, (SELECT max(s.finished_at) FROM procurement_stage_runs s WHERE s.record_id=r.id AND s.stage='extract' AND s.is_current=1) AS extractedAt FROM records r WHERE ${where}${filter ? ` AND ${filter.sql}` : ''}${key ? ` AND r.id${back ? '<' : '>'}?` : ''} ORDER BY r.id${back ? ' DESC' : ''} LIMIT ?`,
    parameters: [...(filter?.parameters ?? []), ...(key ? [key] : []), size + 1],
  };
}
export const FACTS_SQL = (count: number, scope: ColumnScope = {}) => `SELECT f.id, f.record_id AS recordId, f.lot_id AS lotId, ${factKey(!!scope.registry)} AS fieldKey, f.semantic_type AS semanticType, f.status, f.value, f.grounding, rs.state AS reviewState, rs.value AS reviewValue FROM procurement_facts f JOIN procurement_stage_runs s ON s.id=f.stage_run_id LEFT JOIN procurement_review_state rs ON rs.target_type='fact' AND rs.target_id=f.id WHERE s.stage='extract' AND s.is_current=1 AND ${factKey(!!scope.registry)} IN (${quoted(scopeKeys(scope))}) AND f.record_id IN (${placeholders(count)}) AND f.id>? ORDER BY f.id LIMIT 200`;
/** Every resolved field value of the page's notices (all fields: any row marks the notice as reconciled). */
export const FIELD_VALUES_SQL = (count: number) => `SELECT record_id AS recordId, field_def AS fieldKey, lot_id AS lotId, state, value, value_type AS valueType, winning_fact_id AS winningFactId, portal_value AS portalValue, discrepancy FROM procurement_field_values WHERE record_id IN (${placeholders(count)}) ORDER BY record_id, field_def, lot_id LIMIT 200 OFFSET ?`;
export const REQUIREMENT_COUNTS_SQL = (count: number) => `SELECT q.record_id AS recordId, sum(CASE WHEN q.strength='mandatory' THEN 1 ELSE 0 END) AS mandatory, sum(CASE WHEN q.strength='mandatory' AND q.id NOT IN (SELECT target_id FROM procurement_review_state WHERE target_type='requirement') THEN 1 ELSE 0 END) AS unreviewed, sum(CASE WHEN q.strength='mandatory' AND q.grounding='unverified' THEN 1 ELSE 0 END) AS ungrounded FROM procurement_requirements q JOIN procurement_stage_runs s ON s.id=q.stage_run_id WHERE s.stage='extract' AND s.is_current=1 AND q.id NOT IN (SELECT target_id FROM procurement_review_state WHERE target_type='requirement' AND state='rejected') AND q.record_id IN (${placeholders(count)}) GROUP BY q.record_id`;

export interface GridRow { id: string; title: string; buyer: string; stale: boolean; extractedAt: string | null; cells: Cell[]; mandatory: number; unreviewed: number; ungrounded: number }
export interface GridPage { rows: GridRow[]; hasNext: boolean; hasPrevious: boolean }

export async function readGridPage(scope: GridScope, cursor: Cursor, size = GRID_PAGE, read: typeof sql = sql): Promise<GridPage> {
  const page = gridPageSql(scope, cursor, size), back = !!cursor.before && !cursor.after;
  let rows = await read(page.sql, page.parameters);
  const more = rows.length > size;
  rows = rows.slice(0, size); if (back) rows.reverse();
  const ids = rows.map(row => String(row.id)), facts = new Map<string, FactRow[]>(), requirements = new Map<string, any>(), values = new Map<string, FieldValueCell[]>();
  const columns = scope.columns ?? LEGACY_COLUMNS;
  if (ids.length) {
    let after = '';
    for (;;) {
      const chunk = await read(FACTS_SQL(ids.length, scope), [...ids, after]);
      for (const row of chunk) { const list = facts.get(row.recordId) ?? []; list.push({ ...row, value: json(row.value, null), reviewValue: json(row.reviewValue, null) }); facts.set(row.recordId, list); }
      if (chunk.length < 200) break;
      after = String(chunk.at(-1)!.id);
    }
    for (const row of await read(REQUIREMENT_COUNTS_SQL(ids.length), ids)) requirements.set(row.recordId, row);
    if (scope.registry) for (let offset = 0; ; offset += 200) {
      const chunk = await read(FIELD_VALUES_SQL(ids.length), [...ids, offset]);
      for (const row of chunk) values.set(row.recordId, [...(values.get(row.recordId) ?? []), { fieldKey: row.fieldKey, lotId: String(row.lotId ?? ''), state: row.state, value: json(row.value, null), valueType: row.valueType ?? null, winningFactId: row.winningFactId ?? null, portalValue: row.portalValue ?? null, discrepancy: row.discrepancy ?? null }]);
      if (chunk.length < 200) break;
    }
  }
  return {
    hasNext: back ? true : more, hasPrevious: back ? more : !!cursor.after,
    rows: rows.map(row => {
      const list = facts.get(row.id) ?? [], stale = Number(row.staleRuns ?? 0) > 0, q = requirements.get(row.id), resolved = values.get(row.id);
      return { id: row.id, title: row.title, buyer: row.buyer, stale, extractedAt: row.extractedAt ?? null, mandatory: Number(q?.mandatory ?? 0), unreviewed: Number(q?.unreviewed ?? 0), ungrounded: Number(q?.ungrounded ?? 0),
        cells: columns.map(column => deriveCell(column.key, list.filter(f => f.fieldKey === column.key), stale, resolved && resolved.filter(v => v.fieldKey === column.key), column)) };
    }),
  };
}

export const EVIDENCE_EXPORT_LIMIT = 2000;
/** CSV header for an evidence export: value + state + problems per column, keyed by field key. */
export const evidenceExportHeader = (columns: readonly GridColumn[] = LEGACY_COLUMNS) => ['recordId', 'title', 'buyer', 'extractedAt', ...columns.flatMap(({ key }) => [`${key}.value`, `${key}.state`, `${key}.problems`]), 'mandatoryRequirements', 'mandatoryUnreviewed'];
export const evidenceExportRow = (row: GridRow) => [row.id, row.title, row.buyer, row.extractedAt, ...row.cells.flatMap(cell => [cell.value, CELL_TEXT[cell.state], [...cell.problems].join(' ')]), row.mandatory, row.unreviewed];

// ---- Columns from the field registry -------------------------------------------------------------------------------

/** Registered fields with how many notices have a resolved (not "not found") value; fails with "no such table" before schema v3. */
export const GRID_COLUMNS_SQL = "SELECT d.key, d.label, d.value_type AS valueType, d.config, d.group_key AS groupKey, (SELECT count(*) FROM procurement_field_values v WHERE v.field_def=d.key AND v.state<>'not_found') AS valueRows FROM procurement_field_defs d WHERE d.status='canonical' AND d.key<>'other' ORDER BY d.key LIMIT 200 OFFSET ?";
export interface RegistryColumn extends GridColumn { valueRows: number }
export interface GridColumns { registry: boolean; available: RegistryColumn[]; defaults: GridColumn[] }
const GROUP_ORDER: readonly string[] = FIELD_GROUPS;
const groupRank = (key: string | null | undefined) => { const i = GROUP_ORDER.indexOf(key ?? 'other'); return i < 0 ? GROUP_ORDER.length : i; };

/** Pure part of `readGridColumns`: the original fields first (original labels), then registered fields with values. */
export function gridColumns(rows: any[]): GridColumns {
  const available: RegistryColumn[] = rows.map(row => ({ key: String(row.key), label: FIELD_TEXT[row.key] ?? String(row.label ?? row.key), groupKey: row.groupKey ?? null, valueRows: Number(row.valueRows ?? 0),
    def: { key: String(row.key), label: String(row.label ?? row.key), valueType: row.valueType as ValueType, config: json<FieldConfig>(row.config, {}) } }))
    .sort((a, b) => Number(!GRID_FIELDS.includes(a.key as never)) - Number(!GRID_FIELDS.includes(b.key as never)) || groupRank(a.groupKey) - groupRank(b.groupKey) || a.label.localeCompare(b.label));
  const byKey = new Map(available.map(column => [column.key, column]));
  // The original fields stay by default only while some notice has a value for them (the closing date always does).
  const original = GRID_FIELDS.map(key => byKey.get(key) ?? LEGACY_COLUMNS.find(column => column.key === key)!)
    .filter(column => column.key === 'closing_date' || !byKey.has(column.key) || byKey.get(column.key)!.valueRows > 0);
  // Then the registered fields stated in the most notices, so the default grid stays readable; the chooser has the rest.
  const common = available.filter(column => !isLegacyFieldKey(column.key) && column.valueRows > 0)
    .sort((a, b) => b.valueRows - a.valueRows || available.indexOf(a) - available.indexOf(b))
    .slice(0, Math.max(0, DEFAULT_GRID_COLUMNS - original.length))
    .sort((a, b) => available.indexOf(a) - available.indexOf(b));
  const defaults = [...original, ...common].slice(0, MAX_GRID_COLUMNS);
  return { registry: true, available, defaults };
}
/** The registry's columns, or the original fields when the catalog has no registry yet. */
export async function readGridColumns(read: typeof sql = sql): Promise<GridColumns> {
  const rows: any[] = [];
  try {
    for (let offset = 0; ; offset += 200) { const chunk = await read(GRID_COLUMNS_SQL, [offset]); rows.push(...chunk); if (chunk.length < 200) break; }
  } catch (e) {
    if (/no such (table|column)/i.test((e as Error)?.message ?? '')) return { registry: false, available: [], defaults: LEGACY_COLUMNS };
    throw e;
  }
  return gridColumns(rows);
}
/** The columns a `cols` URL value names (comma-separated keys, in registry order), or the defaults when it names none. */
export function chosenColumns(columns: GridColumns, cols: string | null | undefined): GridColumn[] {
  if (!cols || !columns.registry) return columns.defaults;
  const wanted = new Set(cols.split(',').map(key => key.trim()).filter(Boolean));
  const picked = [...columns.defaults.filter(column => wanted.has(column.key)), ...columns.available.filter(column => wanted.has(column.key) && !columns.defaults.some(d => d.key === column.key))];
  const ordered = columns.available.length ? [...picked].sort((a, b) => columns.available.findIndex(c => c.key === a.key) - columns.available.findIndex(c => c.key === b.key)) : picked;
  return ordered.length ? ordered.slice(0, MAX_GRID_COLUMNS) : columns.defaults;
}
/** The `cols` URL value for a choice: null when it is the default set. */
export function colsParam(columns: GridColumns, keys: string[]): string | null {
  const defaults = columns.defaults.map(column => column.key);
  return keys.length === defaults.length && keys.every(key => defaults.includes(key)) ? null : keys.join(',');
}
