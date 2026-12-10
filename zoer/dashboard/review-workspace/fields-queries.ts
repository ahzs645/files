import { FIELD_GROUPS, acceptedTypes, equivalentField, inferFieldGroup, isLegacyFieldKey, optionText, renderValue, valueIdentity as typedValueIdentity, type FieldConfig, type FieldDefLike, type ListItem, type RenderedValue, type RenderState, type ValueType } from '@bcbid/procurement-core';
import { sql } from '../procurement/display';
import { json } from './queries';
import { recordColumns } from './queue';
import { readPages } from './notice-queries';

/**
 * Field registry reads (CONTRACT §2 v3: `procurement_field_defs`, `procurement_field_values`, `procurement_facts.field_def`).
 * Everything goes through the SELECT-only bridge; a catalog still on schema < 3 has none of these tables, which callers
 * show as a short "update Zoer" note rather than an error. Writes are `procurement.write` `field.*` ops (actions.ts).
 */
export const FIELD_STATUSES = ['discovered', 'canonical', 'merged', 'retired'] as const;
export type FieldStatus = typeof FIELD_STATUSES[number];
export const STATUS_TEXT: Record<FieldStatus, string> = { discovered: 'Discovered', canonical: 'Registered', merged: 'Merged', retired: 'Retired' };
export const STATUS_HINT: Record<FieldStatus, string> = {
  discovered: 'Proposed by the AI while reading documents. Not asked for in extraction until someone registers it.',
  canonical: 'Part of the registry: every extraction asks for it.',
  merged: 'Folded into another field; its observations count there.',
  retired: 'Kept as history; no longer extracted or resolved.',
};
export const VALUE_TYPE_TEXT: Record<ValueType, string> = {
  money: 'Amount', money_range: 'Amount range', duration: 'Duration', date: 'Date', enum: 'Choice', boolean_conditional: 'Yes / no',
  percent: 'Percent', list: 'List', text: 'Text', contact: 'Contact', number: 'Number',
};
export const GROUP_TEXT: Record<string, string> = {
  schedule: 'Schedule', submission: 'Submission', commercial: 'Price and payment', insurance: 'Insurance', security: 'Bonds and security', term: 'Contract term',
  eligibility: 'Eligibility', evaluation: 'Evaluation', scope: 'Scope', delivery: 'Delivery and warranty', technical: 'Technical and data', legal: 'Legal',
  parties: 'Buyer and contacts', other: 'Other details',
};
export const groupText = (key: string | null | undefined) => key ? GROUP_TEXT[key] ?? key.replace(/_/g, ' ') : 'No group';
/** A field's category: the one a person chose, else the one core infers from its key and label (`discovered` fields). */
export const fieldGroupOf = (def: { key: string; label?: string | null; groupKey?: string | null; valueType?: string | null }) =>
  def.groupKey || inferFieldGroup(def.key, def.label, def.valueType);
export const valueTypeText = (type: string | null | undefined) => type && type in VALUE_TYPE_TEXT ? VALUE_TYPE_TEXT[type as ValueType] : type || 'Unknown type';

export interface FieldDef {
  key: string; label: string; description: string; valueType: ValueType; config: FieldConfig; groupKey: string | null; status: FieldStatus;
  mergedInto: string | null; aliases: string[]; seenRecords: number; seenObservations: number; firstSeenAt: string | null;
  promotedAt: string | null; promotedBy: string | null; version: number;
}
/** Registry rows, discovered first, then by how many notices state them. */
export const FIELD_DEFS_SQL = "SELECT key, label, description, value_type AS valueType, config, group_key AS groupKey, status, merged_into AS mergedInto, aliases, seen_records AS seenRecords, seen_observations AS seenObservations, first_seen_at AS firstSeenAt, promoted_at AS promotedAt, promoted_by AS promotedBy, version FROM procurement_field_defs ORDER BY CASE status WHEN 'discovered' THEN 0 WHEN 'canonical' THEN 1 WHEN 'merged' THEN 2 ELSE 3 END, seen_records DESC, key";
const missingSchema = (e: unknown) => /no such (table|column)/i.test((e as Error)?.message ?? '');
export const toFieldDef = (row: any): FieldDef => ({
  key: String(row.key), label: String(row.label ?? row.key), description: String(row.description ?? ''), valueType: row.valueType as ValueType, config: json<FieldConfig>(row.config, {}) ?? {},
  groupKey: row.groupKey ?? null, status: row.status as FieldStatus, mergedInto: row.mergedInto ?? null, aliases: json<string[]>(row.aliases, []) ?? [],
  seenRecords: Number(row.seenRecords ?? 0), seenObservations: Number(row.seenObservations ?? 0), firstSeenAt: row.firstSeenAt ?? null,
  promotedAt: row.promotedAt ?? null, promotedBy: row.promotedBy ?? null, version: Number(row.version ?? 1),
});
/**
 * Fields page search: every word must appear in the label, key, an alias or the description (case-insensitive;
 * `_`, `-` and spaces count as the same, so "closing date" finds `closing_date`).
 */
export function fieldMatches(def: Pick<FieldDef, 'key' | 'label' | 'description' | 'aliases'>, search: string): boolean {
  const fold = (text: string) => text.toLowerCase().replace(/[_\-\s]+/g, ' ');
  const words = fold(search).split(' ').filter(Boolean);
  if (!words.length) return true;
  const haystack = fold([def.label, def.key, def.description, ...def.aliases].join(' '));
  return words.every(word => haystack.includes(word));
}
/** Every registry field, or null when this catalog has no field registry yet (schema < 3). */
export async function readFieldDefs(): Promise<FieldDef[] | null> {
  try { return (await readPages(FIELD_DEFS_SQL)).map(toFieldDef); } catch (e) { if (missingSchema(e)) return null; throw e; }
}

/** Observations of each registry key in current extractions, split by stored value type and status. */
export const FIELD_STATS_SQL = "SELECT f.field_def AS key, f.value_type AS valueType, f.status, count(*) AS n FROM procurement_facts f JOIN procurement_stage_runs s ON s.id=f.stage_run_id WHERE s.stage='extract' AND s.is_current=1 AND f.field_def IS NOT NULL GROUP BY f.field_def, f.value_type, f.status ORDER BY f.field_def, f.value_type, f.status";
export interface FieldStats { observations: number; typed: number }
export async function readFieldStats(): Promise<Map<string, { valueType: string | null; status: string; n: number }[]>> {
  const out = new Map<string, { valueType: string | null; status: string; n: number }[]>();
  for (const row of await readPages(FIELD_STATS_SQL)) out.set(row.key, [...(out.get(row.key) ?? []), { valueType: row.valueType ?? null, status: row.status, n: Number(row.n ?? 0) }]);
  return out;
}
/** Observations, and those that are a stated value of a type the field accepts. */
export function fieldStats(def: FieldDefLike, groups: { valueType: string | null; status: string; n: number }[] = []): FieldStats {
  const accepted = acceptedTypes(def) as string[];
  return groups.reduce((acc, g) => ({ observations: acc.observations + g.n, typed: acc.typed + (g.status === 'stated' && g.valueType && accepted.includes(g.valueType) ? g.n : 0) }), { observations: 0, typed: 0 });
}
/** DESIGN.md "Promotion": suggest registering a discovered field seen in ≥15 notices whose observations are ≥80% a valid value of its type. */
export const PROMOTION_MIN_RECORDS = 15, PROMOTION_MIN_TYPED = 0.8;
export function suggestPromotion(def: Pick<FieldDef, 'status' | 'seenRecords'>, stats: FieldStats): boolean {
  return def.status === 'discovered' && def.seenRecords >= PROMOTION_MIN_RECORDS && stats.observations > 0 && stats.typed / stats.observations >= PROMOTION_MIN_TYPED;
}
export const typedShare = (stats: FieldStats) => stats.observations ? Math.round(100 * stats.typed / stats.observations) : null;

/** Fields a merge may fold `def` into: active (registered or discovered), not itself, and accepting its value type (the host refuses others). */
export function mergeTargets(def: FieldDef, defs: FieldDef[]): FieldDef[] {
  return defs.filter(t => t.key !== def.key && (t.status === 'canonical' || t.status === 'discovered') && t.key !== 'other' && (acceptedTypes(t) as string[]).includes(def.valueType))
    .sort((a, b) => (a.status === b.status ? 0 : a.status === 'canonical' ? -1 : 1) || a.label.localeCompare(b.label));
}
/**
 * The active field a discovered field is most likely another spelling of (same words in its key, or the same label),
 * when a merge into it is allowed. Registered fields are preferred; null when nothing matches.
 */
export function likelyDuplicate(def: FieldDef, defs: FieldDef[]): FieldDef | null {
  if (def.status !== 'discovered') return null;
  const targets = mergeTargets(def, defs);
  return equivalentField(targets.filter(t => t.status === 'canonical'), def.key, def.label) ?? equivalentField(targets.filter(t => t.status === 'discovered' && (t.seenRecords > def.seenRecords || (t.seenRecords === def.seenRecords && t.key < def.key))), def.key, def.label);
}
/** What a person may do with a field (the host's rules: only discovered fields promote; built-in fields never merge or retire). */
export function fieldActions(def: Pick<FieldDef, 'key' | 'status'>) {
  const legacy = isLegacyFieldKey(def.key), active = def.status === 'canonical' || def.status === 'discovered';
  return { promote: def.status === 'discovered', merge: !legacy && active, retire: !legacy && def.status !== 'retired' };
}

/** Recent observations of one field with their quote and notice; v1 facts (no field_def) match by their legacy key. */
export const FIELD_SAMPLES_SQL = `SELECT f.id, f.record_id AS recordId, ${recordColumns('r').title} AS title, f.status, f.value, f.value_type AS valueType, f.semantic_type AS semanticType, f.proposed_label AS proposedLabel, f.qualifier, (SELECT p.quote FROM procurement_spans p WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS quote FROM procurement_facts f JOIN procurement_stage_runs s ON s.id=f.stage_run_id JOIN records r ON r.id=f.record_id WHERE s.stage='extract' AND s.is_current=1 AND f.id IN (SELECT id FROM procurement_facts WHERE field_def=? UNION SELECT id FROM procurement_facts WHERE field_def IS NULL AND field_key=?) ORDER BY f.created_at DESC, f.id LIMIT 24`;
export interface FieldSample { id: string; recordId: string; title: string; status: string; value: unknown; valueType: string | null; proposedLabel: string | null; qualifier: string | null; quote: string | null }
/** Up to `limit` observations, one per notice, quoted ones first. */
export async function readFieldSamples(key: string, limit = 3): Promise<FieldSample[]> {
  const rows: FieldSample[] = (await sql(FIELD_SAMPLES_SQL, [key, key])).map(row => ({ ...row, value: json(row.value, null), title: String(row.title || 'Untitled opportunity') }));
  return pickSamples(rows, limit);
}
export function pickSamples(rows: FieldSample[], limit = 3): FieldSample[] {
  const seen = new Set<string>(), out: FieldSample[] = [];
  for (const row of [...rows].sort((a, b) => Number(!a.quote) - Number(!b.quote))) {
    if (seen.has(row.recordId)) continue;
    seen.add(row.recordId); out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

// ---- One notice's resolved values --------------------------------------------------------------
const winning = (column: string) => `(SELECT ${column} FROM procurement_spans p LEFT JOIN procurement_extractions e ON e.id=p.extraction_id WHERE p.target_type='fact' AND p.target_id=v.winning_fact_id ORDER BY p.start_cp LIMIT 1)`;
export const NOTICE_FIELD_VALUES_SQL = `SELECT v.field_def AS fieldKey, v.lot_id AS lotId, v.state, v.value, v.value_type AS valueType, v.qualifier, v.variants, v.winning_fact_id AS winningFactId, v.contributing_fact_ids AS contributingFactIds, v.superseded_fact_ids AS supersededFactIds, v.portal_value AS portalValue, v.discrepancy, v.updated_at AS updatedAt, d.label, d.value_type AS defType, d.group_key AS groupKey, d.status AS defStatus, ${winning('p.quote')} AS quote, ${winning('p.page')} AS page, ${winning('e.document_id')} AS documentId, ${winning('e.name')} AS sourceName, ${winning('e.source_kind')} AS sourceKind, d.version AS defVersion, d.config AS defConfig, (SELECT r.state FROM procurement_review_state r WHERE r.target_type='fact' AND r.target_id=v.winning_fact_id) AS winningReview, (SELECT r.revision FROM procurement_review_state r WHERE r.target_type='fact' AND r.target_id=v.winning_fact_id) AS winningRevision FROM procurement_field_values v LEFT JOIN procurement_field_defs d ON d.key=v.field_def WHERE v.record_id=? ORDER BY v.field_def, v.lot_id`;
export interface Variant { qualifier: string | null; state: string; valueType: ValueType | null; value: unknown; factId: string | null }
export interface NoticeFieldValue {
  fieldKey: string; label: string; lotId: string; state: RenderState; value: unknown; valueType: ValueType | null; defType: ValueType; groupKey: string | null; defStatus: string | null;
  qualifier: string | null; variants: Variant[]; winningFactId: string | null; contributingFactIds: string[]; superseded: number; portalValue: string | null; discrepancy: string | null;
  quote: string | null; page: number | null; documentId: string | null; sourceName: string | null; sourceKind: string | null; rendered: RenderedValue;
  supersededFactIds: string[]; defVersion: number | null; options: string[]; multiple: boolean;
  /** The person's review of the shown statement (accepted, corrected…) and its revision for the next write. */
  winningReview: string | null; winningRevision: number;
  /** Other fields of this notice stating the same thing, folded into this row by `uniqueRows`. */
  alsoFiledAs?: string[];
}
const GROUP_ORDER: readonly string[] = FIELD_GROUPS;
export function toNoticeFieldValue(row: any): NoticeFieldValue {
  const defType = (row.defType ?? row.valueType ?? 'text') as ValueType, value = json(row.value, null), valueType = (row.valueType ?? null) as ValueType | null;
  const def: FieldDefLike = { key: row.fieldKey, label: row.label ?? row.fieldKey, valueType: defType };
  return {
    fieldKey: row.fieldKey, label: String(row.label ?? row.fieldKey), lotId: String(row.lotId ?? ''), state: row.state as RenderState, value, valueType, defType, groupKey: fieldGroupOf({ key: row.fieldKey, label: row.label, groupKey: row.groupKey, valueType: defType }), defStatus: row.defStatus ?? null,
    qualifier: row.qualifier ?? null, variants: json<Variant[]>(row.variants, []) ?? [], winningFactId: row.winningFactId ?? null, contributingFactIds: json<string[]>(row.contributingFactIds, []) ?? [], superseded: (json<string[]>(row.supersededFactIds, []) ?? []).length,
    portalValue: row.portalValue ?? null, discrepancy: row.discrepancy ?? null, quote: row.quote ?? null, page: row.page == null ? null : Number(row.page),
    documentId: row.documentId ?? null, sourceName: row.sourceName ?? null, sourceKind: row.sourceKind ?? null, rendered: renderValue(def, value, row.state as RenderState, valueType),
    supersededFactIds: json<string[]>(row.supersededFactIds, []) ?? [], defVersion: row.defVersion == null ? null : Number(row.defVersion),
    options: json<{ options?: string[] }>(row.defConfig, {})?.options ?? [], multiple: !!json<{ multiple?: boolean }>(row.defConfig, {})?.multiple,
    winningReview: row.winningReview ?? null, winningRevision: Number(row.winningRevision ?? 0),
  };
}
/** This notice's resolved field values by group, then label; null when the catalog has no field registry (schema < 3). */
export async function readNoticeFieldValues(recordId: string): Promise<NoticeFieldValue[] | null> {
  let rows: any[];
  try { rows = await readPages(NOTICE_FIELD_VALUES_SQL, [recordId]); } catch (e) { if (missingSchema(e)) return null; throw e; }
  const group = (key: string | null) => { const i = GROUP_ORDER.indexOf(key ?? 'other'); return i < 0 ? GROUP_ORDER.length : i; };
  return rows.map(toNoticeFieldValue).sort((a, b) => group(a.groupKey) - group(b.groupKey) || a.label.localeCompare(b.label) || a.lotId.localeCompare(b.lotId));
}

/** Words for a field value's state; null for a plain resolved value. */
export const VALUE_STATE_TEXT: Record<string, { text: string; tone: 'supported' | 'needs_information' | 'blocker' | 'stale' | 'neutral' } | undefined> = {
  superseded_resolved: { text: 'Updated by a later document', tone: 'stale' },
  conflicting: { text: 'Conflicting', tone: 'blocker' },
  explicitly_absent: { text: 'Stated as not provided', tone: 'neutral' },
  not_found: { text: 'Not found in documents', tone: 'neutral' },
};
/**
 * A listing value as stored in `records.data` (`portal_value`): ISO instants read like rendered document dates
 * (`YYYY-MM-DD HH:MM`, BC time, as the host compares them); anything else is shown as stored.
 */
export function portalText(value: unknown): string | null {
  if (value == null || value === '') return null;
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(text) && Number.isFinite(Date.parse(text)))
    return `${renderValue('date', { precision: 'instant', iso: new Date(text).toISOString(), zone: 'America/Vancouver', raw: text }, 'resolved').text} (BC time)`;
  return text;
}
/** How the documents compare with the source listing (`portal` names it, e.g. "BC Bid"); null when not compared. */
export function discrepancyText(discrepancy: string | null, portalValue: string | null, portal: string): { text: string; tone: 'supported' | 'needs_information' | 'neutral' } | null {
  switch (discrepancy) {
    case 'match': return { text: `Matches ${portal}`, tone: 'supported' };
    case 'differs': return { text: `${portal} says ${portalText(portalValue) ?? 'something else'}`, tone: 'needs_information' };
    case 'docs_missing': return { text: `Only ${portal} states this${portalValue ? `: ${portalText(portalValue)}` : ''}`, tone: 'neutral' };
    case 'portal_missing': return { text: `Not on the ${portal} listing`, tone: 'neutral' };
    case 'not_comparable': return { text: `Not compared with ${portal}`, tone: 'neutral' };
    default: return null;
  }
}
/** The `declared_mismatch` change detail (host fields.ts reconcileRecord) as one reader sentence. */
export function mismatchText(detail: any, portal: string): string {
  const label = typeof detail?.label === 'string' && detail.label ? detail.label : typeof detail?.fieldKey === 'string' ? detail.fieldKey : 'A field';
  const listed = portalText(detail?.portalValue) ?? 'nothing';
  const documents = detail?.documentValue == null || detail.documentValue === '' ? 'nothing readable' : String(detail.documentValue);
  return `${label}: ${portal} says ${listed}; the documents say ${documents}.`;
}

// ---- Showing one notice's values once, in plain words ------------------------------------------------------------
/**
 * A saved file's display title. BC Bid names files "<attachment title> - <file name>", and the file name often repeats
 * the title ("Amendment # 3- CNV RFP - Amendment # 3 - CNV RFP.docx"); keep the title part only.
 */
export function sourceTitle(name: string | null | undefined): string | null {
  if (!name) return null;
  const parts = name.split(' - ');
  if (parts.length < 2 || !/\.[a-z0-9]{2,5}$/i.test(parts.at(-1)!)) return name;
  if (/^(?:rfp|rfx|rfq|tender) (?:docs?|documents?)$/i.test(parts[0]!)) {
    return parts.slice(1).join(' - ').replace(/\.[a-z0-9]{2,5}$/i, '');
  }
  const squash = (text: string) => text.toLowerCase().replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[^a-z0-9]+/g, '');
  for (let i = 1; i < parts.length; i++) {
    const title = parts.slice(0, i).join(' - '), file = parts.slice(i).join(' - ');
    const normalizedTitle = squash(title);
    if (normalizedTitle === squash(file) || normalizedTitle === squash(parts.slice(i, i * 2).join(' - '))) return title;
  }
  return parts.slice(0, -1).join(' - ');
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

/** One line per value: the value (or its state in words), an optional note, and at most one chip. Nothing is said twice. */
export interface ValueLine { text: string; note: string | null; muted: boolean; chip: { text: string; tone: 'supported' | 'needs_information' | 'blocker' | 'stale' | 'neutral'; title?: string } | null }
export function valueLine(row: Pick<NoticeFieldValue, 'state' | 'rendered' | 'superseded'> & Partial<Pick<NoticeFieldValue, 'quote'>>): ValueLine {
  const detail = row.rendered.detail?.split('; ').filter(part => part && part !== 'superseded an earlier statement').join('; ') || null;
  switch (row.state) {
    case 'explicitly_absent': return { text: /\b(?:is|are|will be|shall be) not required[.!]?$/i.test(row.quote?.trim() ?? '') ? 'Not required' : 'Stated as not provided', note: null, muted: true, chip: null };
    case 'conflicting': return { text: 'Sources disagree', note: null, muted: false, chip: { text: 'Check', tone: 'blocker' } };
    case 'not_found': return { text: 'Not found in the documents', note: null, muted: true, chip: null };
    case 'superseded_resolved': return { text: row.rendered.text, note: detail, muted: false, chip: { text: 'Updated by a later document', tone: 'stale', title: row.superseded ? `Replaced ${row.superseded} earlier statement${row.superseded === 1 ? '' : 's'}` : undefined } };
    default: return { text: row.rendered.text, note: detail, muted: row.rendered.tone === 'muted', chip: null };
  }
}
/**
 * Drops rows that would read identically (same label, lot and value), and a second field resting on the very same
 * statement (same quote and value, e.g. "Fixed fee rate" and "Unit fee rate" both reading "$150 for a 2 hour exam
 * session"). A field the AI proposed is also folded into another field of the notice when both hold the same value
 * (same date, amount or duration, whatever the wording) and their names share a telling word ("Anticipated award
 * date" and "Expected award date"); the kept row names it in `alsoFiledAs`. Registered fields win over discovered
 * ones; otherwise the first row stays.
 */
export function uniqueRows(rows: NoticeFieldValue[]): NoticeFieldValue[] {
  const seen = new Set<string>();
  const ordered = [...rows].sort((a, b) => Number(a.defStatus === 'discovered') - Number(b.defStatus === 'discovered'));
  const kept: NoticeFieldValue[] = [], folded = new Map<NoticeFieldValue, string[]>();
  for (const row of ordered) {
    const text = row.rendered.text.trim().toLowerCase();
    const keys = [[row.label.trim().toLowerCase(), row.lotId, row.state, text].join('|')];
    // One sentence can waive multiple requirements individually. Keep each of their labels and citations.
    if (row.quote && (row.state === 'resolved' || row.state === 'superseded_resolved')) keys.push(['quote', row.lotId, row.quote.trim().toLowerCase(), text].join('|'));
    if (keys.some(key => seen.has(key))) continue;
    const twin = row.defStatus === 'discovered' ? kept.find(k => sameStatement(k, row)) : undefined;
    if (twin) { const names = folded.get(twin) ?? []; if (!names.includes(row.label)) names.push(row.label); folded.set(twin, names); continue; }
    keys.forEach(key => seen.add(key)); kept.push(row);
  }
  const keep = new Set(kept);
  return rows.filter(row => keep.has(row)).map(row => folded.has(row) ? { ...row, alsoFiledAs: folded.get(row) } : row);
}
const NAME_STOP = new Set(['a', 'an', 'the', 'of', 'for', 'with', 'per', 'and', 'or', 'to', 'in', 'on', 'by', 'date', 'deadline', 'time', 'period', 'value', 'amount', 'detail', 'details', 'number', 'type', 'method', 'required', 'requirement', 'requirements', 'expected', 'anticipated', 'estimated', 'other', 'general', 'information', 'info',
  // Category words: two insurance policies or two prices that happen to be equal are still different fields.
  'insurance', 'coverage', 'liability', 'pricing', 'price', 'prices', 'contract', 'submission', 'evaluation', 'service', 'services', 'bid', 'proposal', 'tender', 'fee', 'fees', 'rate', 'rates', 'cost', 'costs', 'limit', 'schedule', 'scope', 'site', 'project', 'work']);
const nameWords = (row: Pick<NoticeFieldValue, 'label' | 'fieldKey'>) => new Set(`${row.label} ${row.fieldKey}`.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !NAME_STOP.has(w)));
const solicitationNumber = (row: NoticeFieldValue) => {
  if (!/^(?:solicitation_number|solicitation\.reference_number)$/.test(row.fieldKey) || typeof row.value !== 'string') return null;
  const match = /^(?:(rfp|rfq|itq|itt)\s+(?:no\.?\s*)?)?([a-z0-9]+(?:-[a-z0-9]+)*)$/i.exec(row.value.trim());
  return match && /\d/.test(match[2]!) ? { method: match[1]?.toLowerCase(), number: match[2]!.toLowerCase() } : null;
};
/** What a value says, ignoring its wording: the instant or day of a date, the amount of money or time; else its text. */
function valueIdentity(row: NoticeFieldValue): string | null {
  if (row.state !== 'resolved' && row.state !== 'superseded_resolved') return null;
  const v = row.value as Record<string, any> | null, type = row.valueType ?? row.defType;
  if (v && typeof v === 'object') {
    if (type === 'date' && (v.iso || v.date)) return `date:${v.iso ?? v.date}`;
    if (type === 'duration' && v.amount != null && v.unit) return `duration:${typedValueIdentity(type, v)}`;
    if (type === 'money' && (v.lower != null || v.upper != null)) return `money:${v.lower ?? ''}:${v.upper ?? ''}`;
    // 3.17 ha and 3.170602 ha are one area: numbers compare at three significant figures.
    // A list is its items, in any order ("4 items" is how it is shown, not what it says).
    if (Array.isArray(v.items)) return `list:${v.items.map((i: any) => `${String(i?.text ?? '').trim().toLowerCase()}|${String(i?.qualifier ?? '').trim().toLowerCase()}`).sort().join('\n')}`;
    if (type === 'number' && typeof v.n === 'number') return `number:${Number(v.n.toPrecision(3))}:${String(v.unit ?? '').replace(/\([^)]*\)/g, '').trim().toLowerCase()}`;
  }
  const text = row.rendered.text.trim().toLowerCase();
  return text ? `text:${text}` : null;
}
/** Two rows of one notice that say the same thing: same lot, qualifier and value, from one passage or under names sharing a word. */
function sameStatement(a: NoticeFieldValue, b: NoticeFieldValue): boolean {
  // A note on one side only ("Anticipated execution of purchase order") does not make it another value.
  if (a.lotId !== b.lotId || (a.qualifier && b.qualifier && a.qualifier !== b.qualifier)) return false;
  const id = valueIdentity(a);
  const other = valueIdentity(b);
  if (!id || !other) return false;
  const first = solicitationNumber(a), second = solicitationNumber(b);
  if (first && second && first.number === second.number && (!first.method || !second.method || first.method === second.method)) return true;
  if (id !== other) return false;
  if (a.quote && b.quote && a.quote.trim().toLowerCase() === b.quote.trim().toLowerCase()) return true;
  const words = nameWords(a);
  return [...nameWords(b)].some(w => words.has(w));
}
const QUALIFIER_STOP = new Set(['a', 'an', 'the', 'of', 'for', 'with', 'per', 'and', 'or', 'to', 'in', 'on', 'new']);
const qualifierWords = (q: string | null) => new Set((q ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(w => w && !QUALIFIER_STOP.has(w)));
/**
 * A field's qualified values (one per qualifier), with re-worded duplicates folded: the same value under qualifiers
 * that share most of their words ("modified exam add-on" and "modified exam surcharge (with reader)", both $50) is
 * one line. The longer qualifier stays. `text` renders a variant.
 */
export function uniqueVariants<V extends { qualifier: string | null }>(variants: V[], text: (variant: V) => string): V[] {
  const kept: Array<{ v: V; text: string; words: Set<string> }> = [];
  for (const v of [...variants].sort((a, b) => (b.qualifier?.length ?? 0) - (a.qualifier?.length ?? 0))) {
    const t = text(v), words = qualifierWords(v.qualifier);
    const same = kept.find(k => k.text === t && (() => { const shared = [...words].filter(w => k.words.has(w)).length; return shared > 0 && shared * 2 >= Math.min(words.size, k.words.size); })());
    if (!same) kept.push({ v, text: t, words });
  }
  const keep = new Set(kept.map(k => k.v));
  return variants.filter(v => keep.has(v));
}

const listEntries = (value: unknown): ListItem[] => {
  const items = (value as { items?: unknown } | null)?.items;
  return Array.isArray(items) ? items
    .filter(item => typeof item?.text === 'string' && item.text.trim() !== '')
    .map(item => ({ text: item.text, qualifier: typeof item.qualifier === 'string' ? item.qualifier : null })) : [];
};
const normalLabel = (label: string | null) => label?.trim().toLowerCase() ?? '';
const listEntryKey = (item: ListItem) => JSON.stringify([normalLabel(item.text), normalLabel(item.qualifier)]);

/** Show the wording of qualified list entries and omit entries already stated with that qualifier above. */
export function fieldVariantLines(row: Pick<NoticeFieldValue, 'defType' | 'value' | 'valueType' | 'variants'>): Array<{ qualifier: string | null; text: string }> {
  const mainItems = new Set((row.valueType === 'list' ? listEntries(row.value) : []).map(listEntryKey));
  const mainContact = row.valueType === 'contact' ? typedValueIdentity('contact', row.value) : null;
  const variants = row.variants.flatMap(variant => {
    const { qualifier, state, value, valueType } = variant;
    if (state === 'conflicting') return [{ qualifier, text: 'Sources disagree' }];
    const type = valueType ?? row.defType;
    const items = type === 'list' ? listEntries(value) : [];
    if (!items.length) {
      const rendered = renderValue(type, value, state as RenderState, valueType);
      const raw = rendered.raw && (type === 'date' && /\b(?:or|unless|subject to)\b/i.test(rendered.raw)
        || type === 'duration' && /\b(?:longer|shorter) of\b/i.test(rendered.raw)) ? rendered.raw : null;
      if (type === 'contact' && rendered.detail && typedValueIdentity('contact', value) !== mainContact) {
        const label = normalLabel(qualifier ? optionText(qualifier) : null);
        const details = rendered.detail.split(' · ').filter(part => normalLabel(part) !== label);
        return [{ qualifier, text: [rendered.text, ...details].join(' · ') }];
      }
      const tax = (type === 'money' || type === 'money_range') && rendered.detail?.split('; ').find(part => /^tax (?:inclusive|exclusive)$/.test(part));
      if (tax) return [{ qualifier, text: `${rendered.text} (${tax})` }];
      return [{ qualifier, text: raw ?? rendered.text }];
    }
    const scope = normalLabel(qualifier);
    const extra = items.filter(item => normalLabel(item.qualifier) !== scope || !mainItems.has(listEntryKey(item)));
    if (!extra.length) return [];
    return [{ qualifier, text: extra.map(item => {
      if (!item.qualifier || normalLabel(item.qualifier) === scope) return item.text;
      const detail = /^[a-z]+(?:_[a-z]+)+$/.test(item.qualifier) ? optionText(item.qualifier) : item.qualifier;
      return `${item.text} (${detail})`;
    }).join('; ') }];
  });
  return uniqueVariants(variants, variant => variant.text);
}
/**
 * What a value still needs from a person, or null. `conflict`: the sources disagree and nothing was chosen.
 * `listing`: the documents and the listing disagree and nobody has checked which is right. `option`: a choice field
 * holds wording that is not one of its options. A person's accepted or corrected value settles all three.
 */
export type FieldProblem = 'conflict' | 'listing' | 'option';
export function fieldProblem(row: Pick<NoticeFieldValue, 'state' | 'discrepancy' | 'defType' | 'value' | 'winningReview'>): FieldProblem | null {
  if (row.winningReview === 'accepted' || row.winningReview === 'corrected') return null;
  if (row.state === 'conflicting') return 'conflict';
  if (row.discrepancy === 'differs') return 'listing';
  if (row.defType === 'enum' && row.value && typeof row.value === 'object' && !(row.value as { option?: unknown }).option && (row.state === 'resolved' || row.state === 'superseded_resolved')) return 'option';
  return null;
}
/** Rows in category order, each category once. */
export function groupRows(rows: NoticeFieldValue[]): Array<{ group: string; rows: NoticeFieldValue[] }> {
  const out = new Map<string, NoticeFieldValue[]>();
  for (const row of rows) out.set(row.groupKey ?? 'other', [...(out.get(row.groupKey ?? 'other') ?? []), row]);
  const rank = (key: string) => { const i = GROUP_ORDER.indexOf(key); return i < 0 ? GROUP_ORDER.length : i; };
  return [...out.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([group, list]) => ({ group, rows: list }));
}

/** The statements behind a conflicting value, with where each came from. */
export const FIELD_CANDIDATES_SQL = (count: number) => `SELECT f.id, f.value, f.value_type AS valueType, f.status, f.qualifier, (SELECT p.quote FROM procurement_spans p WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS quote, (SELECT p.page FROM procurement_spans p WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS page, (SELECT e.document_id FROM procurement_spans p JOIN procurement_extractions e ON e.id=p.extraction_id WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS documentId, (SELECT e.name FROM procurement_spans p JOIN procurement_extractions e ON e.id=p.extraction_id WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS sourceName, (SELECT e.source_kind FROM procurement_spans p JOIN procurement_extractions e ON e.id=p.extraction_id WHERE p.target_type='fact' AND p.target_id=f.id ORDER BY p.start_cp LIMIT 1) AS sourceKind, (SELECT r.state FROM procurement_review_state r WHERE r.target_type='fact' AND r.target_id=f.id) AS reviewState, coalesce((SELECT r.revision FROM procurement_review_state r WHERE r.target_type='fact' AND r.target_id=f.id),0) AS revision FROM procurement_facts f WHERE f.record_id=? AND f.id IN (${Array.from({ length: count }, () => '?').join(',')}) ORDER BY f.id`;
export interface FieldCandidate { id: string; text: string; quote: string | null; page: number | null; documentId: string | null; source: string | null; fromListing: boolean; revision: number; reviewState: string | null }
/** The statements behind a value (`ids`, by default the contributing ones), one per distinct wording. */
export async function readFieldCandidates(recordId: string, row: Pick<NoticeFieldValue, 'fieldKey' | 'label' | 'defType' | 'contributingFactIds'>, factIds: string[] = row.contributingFactIds): Promise<FieldCandidate[]> {
  const ids = factIds.slice(0, 12);
  if (!ids.length) return [];
  const def: FieldDefLike = { key: row.fieldKey, label: row.label, valueType: row.defType };
  const seen = new Set<string>(), out: FieldCandidate[] = [];
  for (const r of await sql(FIELD_CANDIDATES_SQL(ids.length), [recordId, ...ids])) {
    const text = renderValue(def, json(r.value, null), (r.status === 'stated' ? 'resolved' : r.status) as RenderState, (r.valueType ?? null) as ValueType | null).text;
    const key = text.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: r.id, text: r.qualifier ? `${text} (${r.qualifier})` : text, quote: r.quote ?? null, page: r.page == null ? null : Number(r.page), documentId: r.documentId ?? null, source: r.sourceKind === 'notice' ? 'Saved notice' : sourceTitle(r.sourceName),
      fromListing: r.sourceKind === 'notice', revision: Number(r.revision ?? 0), reviewState: r.reviewState ?? null });
  }
  return out;
}
