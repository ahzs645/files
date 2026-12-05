import { acceptedTypes, isLegacyFieldKey, renderValue, type FieldConfig, type FieldDefLike, type RenderedValue, type RenderState, type ValueType } from '@bcbid/procurement-core';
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
  schedule: 'Schedule', commercial: 'Commercial', insurance: 'Insurance', security: 'Security', term: 'Term', eligibility: 'Eligibility',
  evaluation: 'Evaluation', scope: 'Scope', parties: 'Parties', other: 'Other',
};
export const groupText = (key: string | null | undefined) => key ? GROUP_TEXT[key] ?? key.replace(/_/g, ' ') : 'No group';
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
export const NOTICE_FIELD_VALUES_SQL = `SELECT v.field_def AS fieldKey, v.lot_id AS lotId, v.state, v.value, v.value_type AS valueType, v.qualifier, v.variants, v.winning_fact_id AS winningFactId, v.contributing_fact_ids AS contributingFactIds, v.superseded_fact_ids AS supersededFactIds, v.portal_value AS portalValue, v.discrepancy, v.updated_at AS updatedAt, d.label, d.value_type AS defType, d.group_key AS groupKey, d.status AS defStatus, ${winning('p.quote')} AS quote, ${winning('p.page')} AS page, ${winning('e.document_id')} AS documentId, ${winning('e.name')} AS sourceName, ${winning('e.source_kind')} AS sourceKind FROM procurement_field_values v LEFT JOIN procurement_field_defs d ON d.key=v.field_def WHERE v.record_id=? ORDER BY v.field_def, v.lot_id`;
export interface Variant { qualifier: string | null; state: string; valueType: ValueType | null; value: unknown; factId: string | null }
export interface NoticeFieldValue {
  fieldKey: string; label: string; lotId: string; state: RenderState; value: unknown; valueType: ValueType | null; defType: ValueType; groupKey: string | null; defStatus: string | null;
  qualifier: string | null; variants: Variant[]; winningFactId: string | null; superseded: number; portalValue: string | null; discrepancy: string | null;
  quote: string | null; page: number | null; documentId: string | null; sourceName: string | null; sourceKind: string | null; rendered: RenderedValue;
}
const GROUP_ORDER = ['schedule', 'commercial', 'insurance', 'security', 'term', 'eligibility', 'evaluation', 'scope', 'parties', 'other'];
export function toNoticeFieldValue(row: any): NoticeFieldValue {
  const defType = (row.defType ?? row.valueType ?? 'text') as ValueType, value = json(row.value, null), valueType = (row.valueType ?? null) as ValueType | null;
  const def: FieldDefLike = { key: row.fieldKey, label: row.label ?? row.fieldKey, valueType: defType };
  return {
    fieldKey: row.fieldKey, label: String(row.label ?? row.fieldKey), lotId: String(row.lotId ?? ''), state: row.state as RenderState, value, valueType, defType, groupKey: row.groupKey ?? null, defStatus: row.defStatus ?? null,
    qualifier: row.qualifier ?? null, variants: json<Variant[]>(row.variants, []) ?? [], winningFactId: row.winningFactId ?? null, superseded: (json<string[]>(row.supersededFactIds, []) ?? []).length,
    portalValue: row.portalValue ?? null, discrepancy: row.discrepancy ?? null, quote: row.quote ?? null, page: row.page == null ? null : Number(row.page),
    documentId: row.documentId ?? null, sourceName: row.sourceName ?? null, sourceKind: row.sourceKind ?? null, rendered: renderValue(def, value, row.state as RenderState, valueType),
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
