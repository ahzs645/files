/**
 * Display of typed field values (CONTRACT §1 `render.ts`). One function for every value type and
 * value state, so the evidence grid, field panels and exports agree. Unknown stays unknown: a missing
 * currency, unit or time is said, never filled in.
 */
import type { MoneyValue } from './contracts';
import { isMonthWindow, parseDeadline, wallTimeInZone } from './dates';
import { effectiveDuration, effectiveDurationUnit, sortKey, valueTypeOfSemantic, type DurationSpan, type FieldDefLike, type SortKey, type ValueType } from './values';

export type RenderTone = 'neutral' | 'muted' | 'warning' | 'info';
export interface RenderedValue {
  /** Short cell text. */
  text: string;
  /** Longer explanation (basis, condition, what is missing); null when nothing to add. */
  detail: string | null;
  /** Source wording when the value carries one. */
  raw: string | null;
  tone: RenderTone;
  sort: SortKey;
}
/** Field-value states plus the fact statuses a single observation can have. */
export type RenderState = 'resolved' | 'superseded_resolved' | 'conflicting' | 'not_found' | 'explicitly_absent' | 'stated' | 'not_found_in_reviewed_material' | 'not_reviewed' | 'not_applicable';

const grouped = (n: number) => {
  const [int, frac] = String(Math.abs(n)).split('.');
  return (n < 0 ? '-' : '') + int!.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac ? '.' + frac : '');
};
const amount = (n: number, currency: string | null) => currency ? `$${grouped(n)} ${currency}` : `$${grouped(n)}`;
const plural = (n: number, unit: string) => `${grouped(n)} ${unit}${n === 1 ? '' : 's'}`;
const spanText = (s: DurationSpan) => s.amount === null ? 'unstated length' : s.unit ? plural(s.amount, s.unit.replace('_', ' ')) : `${grouped(s.amount)} (unit not stated)`;

/** `YYYY-MM-DD HH:MM` in the value's IANA zone (UTC ISO text when the zone is an offset or unknown). */
function rereadInstant(raw: string | null, v: { zone?: unknown; zoneBasis?: unknown }): string | null {
  if (!raw) return null;
  try { const again = parseDeadline(raw, v.zoneBasis === 'default' && typeof v.zone === 'string' ? { defaultZone: v.zone } : {}); return again.precision === 'instant' ? again.iso : null; }
  catch { return null; }
}
function instantText(iso: string, zone: string | null) {
  try {
    if (!zone || !/\//.test(zone)) throw new Error('offset');
    return wallTimeInZone(iso, zone);
  } catch { return iso.replace('T', ' ').replace(/:\d{2}(\.\d+)?Z$/, ' UTC'); }
}
function moneyText(v: MoneyValue) {
  const parts: string[] = [];
  if (!v.currency && (v.lower !== null || v.upper !== null)) parts.push('currency not stated');
  if (v.basis && v.basis !== 'unknown') parts.push(v.basis.replace(/_/g, ' '));
  if (v.taxBasis && v.taxBasis !== 'unknown') parts.push(`tax ${v.taxBasis}`);
  const text = v.lower === null && v.upper === null ? 'Amount not stated'
    : v.lower !== null && v.upper !== null && v.lower !== v.upper ? `${amount(v.lower, v.currency)} – ${amount(v.upper, v.currency)}`
    : v.lower === null ? `Up to ${amount(v.upper!, v.currency)}`
    : v.upper === null ? `At least ${amount(v.lower, v.currency)}`
    : amount(v.lower, v.currency);
  return { text, detail: parts.length ? parts.join('; ') : null, raw: v.raw ?? null };
}

const looseText = (value: unknown): string => Array.isArray(value) ? value.map(looseText).join('; ')
  : value && typeof value === 'object' ? Object.entries(value).filter(([, x]) => x != null && x !== '').map(([k, x]) => `${k.replace(/_/g, ' ')}: ${looseText(x)}`).join(' · ')
  : String(value);

/** Text for one value of a known type (no state wording). Legacy shapes (date `{raw, precision}`, bare strings) are accepted. */
export function formatTyped(valueType: ValueType, value: unknown): { text: string; detail: string | null; raw: string | null } {
  const v = value as any;
  if (value === null || value === undefined) return { text: '—', detail: null, raw: null };
  switch (valueType) {
    case 'money': case 'money_range': return moneyText(v);
    case 'duration': {
      if (typeof value === 'string') return { text: value, detail: null, raw: value };
      const duration = effectiveDuration(v), [first, ...rest] = Array.isArray(duration.extensions) ? duration.extensions : [];
      const ext = first ? `${rest.length + 1} × ${spanText(first)}${rest.some(e => e.amount !== first.amount || e.unit !== first.unit) ? ' (varied)' : ''} extension${rest.length ? 's' : ''}` : '';
      const base = duration.amount == null && duration.unit == null && ext ? '' : spanText({ ...duration, unit: effectiveDurationUnit(duration) });
      return { text: [base, ext].filter(Boolean).join(' + '), detail: duration.from ? `from ${duration.from}` : null, raw: duration.raw ?? null };
    }
    case 'date': {
      const raw = typeof value === 'string' ? value : v.raw ?? null;
      // The instant is derived from the raw text: read it again, so a value stored by a runtime with older time-zone
      // data (BC's 2026 change) shows the time the source states.
      if (v.precision === 'instant' && v.iso) return { text: instantText(rereadInstant(raw, v) ?? v.iso, v.zone), detail: v.zone ? `${v.zone}${v.zoneBasis === 'default' ? ' (zone assumed)' : ''}` : null, raw };
      if ((v.precision === 'date' || v.precision === 'range') && v.date) return { text: v.precision === 'range' ? `until ${v.date}` : v.date, detail: 'time not stated', raw };
      // A value stored before the parser learned a spelling ("November 12 , 2026") is read again from its text.
      const reread = raw && v.precision !== 'date' && v.precision !== 'instant' && v.precision !== 'range' ? parseDeadline(raw) : null;
      if (reread && reread.precision !== 'unknown') return { ...formatTyped('date', { ...reread, raw }), raw };
      if (typeof raw === 'string' && isMonthWindow(raw)) return { text: raw, detail: null, raw };
      return { text: raw ?? '—', detail: 'not a recognised date', raw };
    }
    case 'enum': return { text: v.option ? optionText(v.option) : v.raw ?? '—', detail: v.option ? null : 'not one of the registered options', raw: v.raw ?? null };
    case 'boolean_conditional': return { text: v.answer === true ? 'Yes' : v.answer === false ? 'No' : 'Conditional', detail: v.condition ?? null, raw: null };
    case 'percent': return { text: `${grouped(v.pct)}%`, detail: v.of ? `of ${v.of}` : null, raw: null };
    case 'list': {
      const items: Array<{ text: string; qualifier: string | null }> = Array.isArray(v.items) ? v.items : [];
      // One item is the value itself; its qualifier is the only detail left to say.
      if (items.length === 1) return { text: items[0]!.text, detail: items[0]!.qualifier ?? null, raw: null };
      return { text: `${items.length} items`, detail: items.length ? items.map(i => i.qualifier ? `${i.text} (${i.qualifier})` : i.text).join('; ') : null, raw: null };
    }
    // v1 text facts are stored as `{raw}`; any other object reads as "key: value" pairs, never as JSON.
    case 'text': return { text: typeof value === 'string' ? value : typeof v?.raw === 'string' ? v.raw : typeof v?.value === 'string' ? v.value : looseText(value), detail: null, raw: null };
    case 'contact': { const text = v.name ?? v.email ?? v.phone ?? '—'; return { text, detail: [v.role, v.email, v.phone].filter(part => part && part !== text).join(' · ') || null, raw: null }; }
    case 'number': return { text: `${grouped(v.n)}${v.unit ? ` ${v.unit}` : ''}`, detail: v.unit ? null : 'unit not stated', raw: null };
  }
}

/** A registered option as words: `lump_sum` → "Lump sum", `it` → "IT". */
const OPTION_WORDS: Record<string, string> = { it: 'IT' };
/** Abbreviations kept in capitals when an option or qualifier key is spelled out ("bc_bid_electronic" → "BC Bid electronic"). */
const OPTION_ACRONYMS: Record<string, string> = { bc: 'BC', bcbid: 'BC Bid', gst: 'GST', pst: 'PST', hst: 'HST', cgl: 'CGL', wsbc: 'WSBC', cor: 'COR', pdf: 'PDF', cad: 'CAD', usd: 'USD', rfp: 'RFP', rfq: 'RFQ', itt: 'ITT', po: 'PO', cpi: 'CPI', ccdc: 'CCDC' };
export const optionText = (option: string) => OPTION_WORDS[option] ?? option.replace(/_/g, ' ')
  .replace(/\bbc bid\b/gi, 'BC Bid').replace(/\b[a-z]+\b/g, w => OPTION_ACRONYMS[w] ?? w).replace(/^./, c => c.toUpperCase());

/**
 * `renderValue(def, value, state)`. `def` may be a registry definition or a bare value type; for a v1
 * fact pass `{key, label, valueType: valueTypeOfSemantic(semanticType)}`. The state decides tone and
 * the wording of absent values; a conflicting field never shows one of its candidates as the answer.
 */
export function renderValue(def: FieldDefLike | ValueType | null, value: unknown, state: RenderState, valueType?: ValueType | null): RenderedValue {
  const type: ValueType = valueType ?? (typeof def === 'string' ? def : def?.valueType) ?? 'text';
  const sort = sortKey(type, value);
  switch (state) {
    case 'conflicting': return { text: 'Conflicting values', detail: 'Sources disagree; review the candidates.', raw: null, tone: 'warning', sort: { num: null, text: null, unit: null } };
    case 'explicitly_absent': return { text: 'Not provided (stated)', detail: 'The source says this is not provided.', raw: null, tone: 'muted', sort };
    case 'not_found': case 'not_found_in_reviewed_material': return { text: 'Not found', detail: 'Not found in the reviewed material; this does not mean it does not apply.', raw: null, tone: 'muted', sort };
    case 'not_reviewed': return { text: 'Not reviewed', detail: null, raw: null, tone: 'muted', sort };
    case 'not_applicable': return { text: 'Not applicable', detail: null, raw: null, tone: 'muted', sort };
    default: {
      const f = formatTyped(type, value);
      const superseded = state === 'superseded_resolved';
      return { ...f, detail: superseded ? [f.detail, 'superseded an earlier statement'].filter(Boolean).join('; ') : f.detail, tone: superseded ? 'info' : 'neutral', sort };
    }
  }
}

/** Convenience for v1 facts: picks the value type from the fact's semantic type. */
export const renderFact = (fact: { semanticType: string; value: unknown; status: string }) =>
  renderValue(null, fact.value, fact.status as RenderState, valueTypeOfSemantic(fact.semanticType) ?? 'text');
