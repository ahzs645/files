/**
 * Typed field values for the field registry (CONTRACT §1 `values.ts`). Each value type has one stored
 * shape; `validateTyped` accepts the model's JSON (plus a few tolerant spellings), never invents a
 * currency, unit or zone, and keeps the source wording in `raw` where the shape has one.
 * `sortKey` projects a value onto `{num, text, unit}` for cross-tender queries; `valueIdentity` is the
 * raw-free comparison string used to tell agreement from conflict.
 */
import { MONEY_BASES, TAX_BASES, isOneOf, type DateValue, type MoneyValue } from './contracts';
import { parseMoney } from './money';
import { parseDeadline } from './dates';

export const VALUE_TYPES = ['money', 'money_range', 'duration', 'date', 'enum', 'boolean_conditional', 'percent', 'list', 'text', 'contact', 'number'] as const;
export type ValueType = (typeof VALUE_TYPES)[number];

export const DURATION_UNITS = ['hour', 'day', 'business_day', 'calendar_day', 'working_day', 'week', 'month', 'year'] as const;
export type DurationUnit = (typeof DURATION_UNITS)[number];

export interface DurationSpan { amount: number | null; unit: DurationUnit | null; months: number | null }
export interface DurationValue extends DurationSpan {
  /** What the duration runs from, as stated ("award", "closing date"); null when not stated. */
  from: string | null;
  /** Optional extension/renewal periods, in order. */
  extensions: DurationSpan[];
  raw: string | null;
}
export interface EnumValue { option: string | null; raw: string }
export interface BooleanConditionalValue { answer: true | false | 'conditional'; condition: string | null }
export interface PercentValue { pct: number; of: string | null }
export interface ListItem { text: string; qualifier: string | null }
export interface ListValue { items: ListItem[] }
export interface ContactValue { name: string | null; role: string | null; email: string | null; phone: string | null }
export interface NumberValue { n: number; unit: string | null }
/** `text` values are plain strings (legacy facts store them that way). */
export type TypedValue = MoneyValue | DurationValue | DateValue | EnumValue | BooleanConditionalValue | PercentValue | ListValue | ContactValue | NumberValue | string;

/** Per-field configuration carried by a registry definition. */
export interface FieldConfig {
  /** Additional value types the field accepts (e.g. a bid bond stated as a percent or an amount). */
  acceptTypes?: ValueType[];
  /** Allowed options for `enum` fields (stored lower-case snake keys). */
  options?: string[];
  /** Legacy semantic types (v1 facts) that map to this field, first = default. */
  semanticTypes?: string[];
  /** Qualifiers commonly seen (e.g. per_occurrence/aggregate); informational, never enforced. */
  qualifiers?: string[];
  /** Free notes for list items (e.g. `partner_can_satisfy` for credentials). */
  itemQualifiers?: string[];
  /**
   * Several values add up: different statements at the same source rank (three dams, two reference requirements)
   * are all kept as a list instead of a conflict.
   */
  multiple?: boolean;
}
export interface FieldDefLike { key: string; label: string; valueType: ValueType; config?: FieldConfig | null }

export type TypedResult = { ok: true; valueType: ValueType; value: TypedValue; warnings: string[] } | { ok: false; error: string };
export interface SortKey { num: number | null; text: string | null; unit: string | null }

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const num = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(v.replace(/,/g, ''))) return Number(v.replace(/,/g, ''));
  return null;
};
const snake = (v: string) => v.normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const normText = (v: string) => v.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

// ---- money -------------------------------------------------------------------------------------
function moneyBound(raw: unknown, path: string, warnings: string[]): number | null | 'invalid' {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    if (!/^\s*\d+(\.\d+)?\s*$/.test(raw)) return 'invalid';
    warnings.push(`${path}: numeric string converted to a number.`);
  } else if (typeof raw !== 'number') return 'invalid';
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 'invalid';
}
/**
 * `{lower, upper, currency, basis, taxBasis, raw}`; also accepts `{amount}` (a point value) or a raw
 * string parsed with `parseMoney` (a bare `$` keeps currency null). Returns an error string when unusable.
 */
export function validateMoneyValue(raw: unknown, warnings: string[] = [], path = 'value'): MoneyValue | string {
  if (typeof raw === 'string') {
    const parsed = parseMoney(raw);
    if (!parsed) return 'Money text has no amount.';
    const { isMaximum: _ignored, ...value } = parsed;
    return value;
  }
  if (!isRecord(raw)) return 'Money value must be an object {lower, upper, currency, basis, taxBasis, raw}.';
  let lowerRaw = raw.lower, upperRaw = raw.upper;
  if (lowerRaw === undefined && upperRaw === undefined && raw.amount !== undefined) { lowerRaw = raw.amount; upperRaw = raw.amount; }
  const lower = moneyBound(lowerRaw, `${path}.lower`, warnings);
  const upper = moneyBound(upperRaw, `${path}.upper`, warnings);
  if (lower === 'invalid' || upper === 'invalid') return 'Money bounds must be finite, non-negative numbers or null.';
  if (lower !== null && upper !== null && lower > upper) return `Money lower bound ${lower} exceeds upper bound ${upper}.`;
  let currency: string | null = null;
  if (raw.currency !== undefined && raw.currency !== null) {
    if (typeof raw.currency !== 'string' || !/^[A-Za-z]{3}$/.test(raw.currency.trim())) return `Currency ${JSON.stringify(raw.currency)} is not a 3-letter code or null.`;
    currency = raw.currency.trim().toUpperCase();
  }
  const enumOf = <T extends string>(values: readonly T[], value: unknown, name: string): T => {
    const v = typeof value === 'string' ? value.trim().toLowerCase() : value;
    if (isOneOf(values, v)) return v;
    if (value !== undefined && value !== null) warnings.push(`${path}.${name}: unknown ${name} ${JSON.stringify(value)}; stored as unknown.`);
    return 'unknown' as T;
  };
  const basis = enumOf(MONEY_BASES, raw.basis, 'basis');
  const taxBasis = enumOf(TAX_BASES, raw.taxBasis, 'taxBasis');
  if (lower === null && upper === null) warnings.push(`${path}: stated money value has no numeric bounds; amount remains unknown.`);
  return { lower, upper, currency, basis, taxBasis, raw: typeof raw.raw === 'string' && raw.raw.trim() ? raw.raw : null };
}

// ---- duration ----------------------------------------------------------------------------------
const UNIT_WORDS: Record<string, DurationUnit> = { hour: 'hour', hours: 'hour', hr: 'hour', hrs: 'hour', day: 'day', days: 'day', week: 'week', weeks: 'week', wk: 'week', month: 'month', months: 'month', mo: 'month', year: 'year', years: 'year', yr: 'year', yrs: 'year', annual: 'year' };
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, twenty: 20, thirty: 30, sixty: 60, ninety: 90 };
const unitOf = (v: unknown): DurationUnit | null => {
  if (typeof v !== 'string') return null;
  const word = v.trim().toLowerCase().replace(/\.$/, '').replace(/\(s\)$/, '').replace(/[-_\s]+/g, '_');
  const singular = word.replace(/^(business|calendar|working)_days$/, '$1_day');
  return isOneOf(DURATION_UNITS, singular) ? singular : UNIT_WORDS[word] ?? null;
};
/** Months only for month/year units: days and weeks are not converted (calendar months vary). */
export const durationMonths = (amount: number | null, unit: DurationUnit | null) => amount === null ? null : unit === 'month' ? amount : unit === 'year' ? amount * 12 : null;
function span(amount: number | null, unit: DurationUnit | null): DurationSpan { return { amount, unit, months: durationMonths(amount, unit) }; }
const AMOUNT_UNIT = new RegExp(`(?:\\b(${Object.keys(NUMBER_WORDS).join('|')})\\b\\s*(?:\\(\\s*\\d+(?:\\.\\d+)?\\s*\\))?|(\\d+(?:\\.\\d+)?))\\s*[- ]?\\s*(hours?|hrs?|(?:(?:business|calendar|working)[-\\s]+)?days?|weeks?|months?|years?|yrs?)\\b`, 'gi');
const EXTENSION_COUNT = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')}|\\d+)\\b(?:\\s*\\(\\s*\\d+\\s*\\))?\\s+(?:additional|further|optional|consecutive|renewal|extension)`, 'i');
const REPEATED_PERIOD_COUNT = new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')}|\\d+)\\b(?:\\s*\\(\\s*\\d+\\s*\\))?\\s+(?:(?:additional|further|optional|consecutive|successive)\\s+)*$`, 'i');
const amountFromWords = (m: RegExpMatchArray) => m[2] !== undefined ? Number(m[2]) : NUMBER_WORDS[m[1]!.toLowerCase()] ?? null;

/** Find an extension-only statement such as “renewed for three (3) one-year periods”. */
function repeatedRenewal(raw: string, match: RegExpMatchArray, period: DurationSpan): DurationSpan[] | null {
  if (!/\b(?:renew\w*|extend\w*|extension\w*|options?|further|additional)\b/i.test(raw)
    || !/^\s+(?:periods?|terms?|renewals?|extensions?|options?)\b/i.test(raw.slice(match.index! + match[0].length))) return null;
  const countText = REPEATED_PERIOD_COUNT.exec(raw.slice(0, match.index))?.[1];
  const count = countText ? NUMBER_WORDS[countText.toLowerCase()] ?? Number(countText) : 0;
  return count > 1 && count <= 20 ? Array.from({ length: count }, () => ({ ...period })) : null;
}

/** Recover a legacy renewal saved as the length of just one of its explicitly repeated periods. */
export function effectiveDuration(value: DurationValue): DurationValue {
  if (!value.amount || !value.unit || typeof value.raw !== 'string' || value.extensions?.length) return value;
  const matches = [...value.raw.matchAll(AMOUNT_UNIT)];
  if (matches.length !== 1 || amountFromWords(matches[0]!) !== value.amount || unitOf(matches[0]![3]) !== value.unit) return value;
  const extensions = repeatedRenewal(value.raw, matches[0]!, span(value.amount, value.unit));
  return extensions ? { ...value, ...span(null, null), extensions } : value;
}

/** Earlier extractions stored every kind of day as `day`; recover an explicit qualifier from the same duration. */
export function effectiveDurationUnit(value: Pick<DurationValue, 'amount' | 'unit' | 'raw'>): DurationUnit | null {
  if (value.unit !== 'day' || typeof value.raw !== 'string') return value.unit ?? null;
  const match = value.raw.matchAll(AMOUNT_UNIT).next().value;
  if (match && amountFromWords(match) === value.amount) {
    const unit = unitOf(match[3]);
    if (unit === 'business_day' || unit === 'calendar_day' || unit === 'working_day') return unit;
  }
  return value.unit;
}

/** Parses "three (3) years with two (2) additional one (1) year extensions", "36 months", "90 days". Never guesses a unit. */
export function parseDuration(raw: string | null | undefined): DurationValue | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const matches = [...raw.matchAll(AMOUNT_UNIT)];
  if (!matches.length) return null;
  const [first, ...rest] = matches.map(m => span(amountFromWords(m), unitOf(m[3])));
  if (!rest.length) {
    const extensions = repeatedRenewal(raw, matches[0]!, first!);
    if (extensions) return { ...span(null, null), from: null, extensions, raw };
  }
  const extensions: DurationSpan[] = [];
  if (rest.length && /extend|extension|renew|option/i.test(raw)) {
    const m = EXTENSION_COUNT.exec(raw);
    const count = m ? NUMBER_WORDS[m[1]!.toLowerCase()] ?? Number(m[1]) : NaN;
    // A stated count repeats the last period ("two additional one-year terms"); otherwise each period is one extension.
    if (Number.isInteger(count) && count > 0 && count <= 20) for (let i = 0; i < count; i++) extensions.push({ ...rest[rest.length - 1]! });
    else extensions.push(...rest);
  }
  return { ...first!, from: null, extensions, raw };
}
function validateDuration(raw: unknown, warnings: string[]): DurationValue | string {
  if (typeof raw === 'string') return parseDuration(raw) ?? 'Duration text has no amount and unit.';
  if (!isRecord(raw)) return 'Duration value must be an object {amount, unit, from, extensions, raw}.';
  const amount = num(raw.amount ?? raw.value);
  const unit = unitOf(raw.unit);
  if (amount === null && unit === null) {
    const fromRaw = str(raw.raw) ? parseDuration(raw.raw as string) : null;
    return fromRaw ?? 'Duration needs an amount and a unit.';
  }
  if (amount !== null && amount < 0) return 'Duration amount must not be negative.';
  if (unit === null && raw.unit !== undefined && raw.unit !== null) warnings.push(`Unknown duration unit ${JSON.stringify(raw.unit)}; stored as null.`);
  if (unit === null) warnings.push('Duration unit not stated; months left unknown.');
  const list = Array.isArray(raw.extensions) ? raw.extensions : Array.isArray(raw.renewals) ? raw.renewals : [];
  const extensions: DurationSpan[] = [];
  for (const item of list) {
    if (typeof item === 'string') { const p = parseDuration(item); if (p) extensions.push(span(p.amount, p.unit)); else warnings.push(`Extension ${JSON.stringify(item)} has no amount/unit; ignored.`); continue; }
    if (!isRecord(item)) { warnings.push('Extension entry is not an object; ignored.'); continue; }
    const count = num(item.count);
    const one = span(num(item.amount ?? item.value), unitOf(item.unit));
    for (let i = 0; i < (count !== null && Number.isInteger(count) && count > 0 && count <= 20 ? count : 1); i++) extensions.push({ ...one });
  }
  const source = str(raw.raw);
  return effectiveDuration({ ...span(amount, effectiveDurationUnit({ amount, unit, raw: source })), from: str(raw.from), extensions, raw: source });
}

// ---- other types -------------------------------------------------------------------------------
function validateDate(raw: unknown): DateValue | string {
  const text = typeof raw === 'string' ? str(raw) : isRecord(raw) ? str(raw.raw) ?? str(raw.iso) ?? str(raw.date) : null;
  if (!text) return 'Date value must be an object with a non-empty raw string.';
  return parseDeadline(text);
}
function validateEnum(def: FieldDefLike, raw: unknown, warnings: string[]): EnumValue | string {
  const rawText = typeof raw === 'string' ? str(raw) : isRecord(raw) ? str(raw.raw) ?? str(raw.option) ?? str(raw.value) : null;
  const candidate = isRecord(raw) ? str(raw.option) ?? str(raw.value) : rawText;
  if (!rawText && !candidate) return 'Enum value needs an option or raw text.';
  const options = def.config?.options ?? [];
  const key = candidate ? snake(candidate) : null;
  const option = key && options.includes(key) ? key : null;
  if (!option) warnings.push(options.length ? `Option ${JSON.stringify(candidate)} is not one of ${options.join('|')}; kept as raw text only.` : 'Field has no registered options; kept as raw text only.');
  return { option, raw: rawText ?? candidate! };
}
function validateBooleanConditional(raw: unknown, warnings: string[]): BooleanConditionalValue | string {
  const parse = (v: unknown): true | false | 'conditional' | null => {
    if (v === true || v === false) return v;
    if (typeof v !== 'string') return null;
    const s = v.trim().toLowerCase();
    return ['yes', 'true', 'required', 'y'].includes(s) ? true : ['no', 'false', 'not required', 'n'].includes(s) ? false : s === 'conditional' ? 'conditional' : null;
  };
  if (!isRecord(raw)) { const a = parse(raw); return a === null ? 'Expected {answer: true|false|"conditional", condition}.' : { answer: a, condition: null }; }
  let answer = parse(raw.answer ?? raw.value);
  const condition = str(raw.condition);
  if (answer === null) return 'boolean_conditional needs answer true, false or "conditional".';
  // A stated condition on a yes/no makes it conditional; keep the model's answer only when no condition is given.
  if (answer !== 'conditional' && condition && answer === true) answer = 'conditional';
  if (answer === 'conditional' && !condition) warnings.push('Conditional answer without a stated condition.');
  return { answer, condition };
}
function validatePercent(raw: unknown): PercentValue | string {
  if (typeof raw === 'string') {
    const m = /(\d+(?:\.\d+)?)\s*(%|percent|per cent)/i.exec(raw);
    return m ? { pct: Number(m[1]), of: null } : 'Percent text has no "%" amount.';
  }
  const pct = isRecord(raw) ? num(raw.pct ?? raw.value ?? raw.percent) : num(raw);
  if (pct === null || pct < 0 || pct > 1000) return 'Percent must be a number between 0 and 1000.';
  return { pct, of: isRecord(raw) ? str(raw.of) : null };
}
function validateList(raw: unknown, warnings: string[]): ListValue | string {
  const items = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.items) ? raw.items : null;
  if (!items) return 'List value must be {items:[{text, qualifier}]} or an array.';
  const out: ListItem[] = [];
  items.forEach((item, i) => {
    if (typeof item === 'string' && item.trim()) out.push({ text: item.trim(), qualifier: null });
    else if (typeof item === 'number' && Number.isFinite(item)) out.push({ text: String(item), qualifier: null });
    else if (isRecord(item) && str(item.text ?? item.item ?? item.name)) out.push({ text: str(item.text ?? item.item ?? item.name)!, qualifier: str(item.qualifier) });
    else warnings.push(`List item ${i} has no text; ignored.`);
  });
  return out.length ? { items: out } : 'List has no items with text.';
}
function validateContact(raw: unknown): ContactValue | string {
  if (!isRecord(raw)) return 'Contact value must be an object {name, role, email, phone}.';
  const value = { name: str(raw.name), role: str(raw.role), email: str(raw.email), phone: str(raw.phone) };
  if (value.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) return `Contact email ${JSON.stringify(value.email)} is not an email address.`;
  return value.name || value.email || value.phone ? value : 'Contact needs a name, email or phone.';
}
function validateNumber(raw: unknown): NumberValue | string {
  if (isRecord(raw)) { const n = num(raw.n ?? raw.value ?? raw.amount); return n === null ? 'Number value needs a finite n.' : { n, unit: str(raw.unit) }; }
  const n = num(raw);
  return n === null ? 'Number value needs a finite n.' : { n, unit: null };
}

type Checked = { value: TypedValue } | { error: string };
function validateAs(def: FieldDefLike, type: ValueType, raw: unknown, warnings: string[]): Checked {
  if (type === 'text') {
    const text = typeof raw === 'string' ? str(raw) : isRecord(raw) && typeof raw.text === 'string' ? str(raw.text) : null;
    return text ? { value: text } : { error: 'Text value must be a non-empty string.' };
  }
  const value = validateShape(def, type, raw, warnings);
  return typeof value === 'string' ? { error: value } : { value };
}
function validateShape(def: FieldDefLike, type: Exclude<ValueType, 'text'>, raw: unknown, warnings: string[]): Exclude<TypedValue, string> | string {
  switch (type) {
    case 'money': return validateMoneyValue(raw, warnings);
    case 'money_range': {
      const v = validateMoneyValue(raw, warnings);
      if (typeof v === 'string') return v;
      return v.lower === null || v.upper === null ? 'A money range needs both lower and upper bounds.' : v;
    }
    case 'duration': return validateDuration(raw, warnings);
    case 'date': return validateDate(raw);
    case 'enum': return validateEnum(def, raw, warnings);
    case 'boolean_conditional': return validateBooleanConditional(raw, warnings);
    case 'percent': return validatePercent(raw);
    case 'list': return validateList(raw, warnings);
    case 'contact': return validateContact(raw);
    case 'number': return validateNumber(raw);
  }
}

/** Value types a definition accepts: its own type first, then `config.acceptTypes`. */
export const acceptedTypes = (def: FieldDefLike): ValueType[] => [...new Set([def.valueType, ...(def.config?.acceptTypes ?? []).filter(t => isOneOf(VALUE_TYPES, t))])];

/**
 * Validates `raw` against a field definition. `hint` (the model's declared valueType) is tried first
 * when the field accepts it; otherwise each accepted type is tried in order and the first that fits wins.
 */
export function validateTyped(def: FieldDefLike, raw: unknown, hint?: unknown): TypedResult {
  if (raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())) return { ok: false, error: 'Stated value is empty.' };
  const accepted = acceptedTypes(def);
  const order = isOneOf(VALUE_TYPES, hint) && accepted.includes(hint) ? [hint, ...accepted.filter(t => t !== hint)] : accepted;
  const errors: string[] = [];
  for (const type of order) {
    const warnings: string[] = [];
    if (hint !== undefined && hint !== null && !accepted.includes(hint as ValueType) && type === order[0]) warnings.push(`Declared valueType ${JSON.stringify(hint)} is not accepted by ${def.key}; validated as ${type}.`);
    const result = validateAs(def, type, raw, warnings);
    if ('value' in result) return { ok: true, valueType: type, value: result.value, warnings };
    errors.push(`${type}: ${result.error}`);
  }
  return { ok: false, error: errors.join(' ') };
}

/** Infers the value type of a legacy (v1) fact from its semantic type. */
export function valueTypeOfSemantic(semanticType: string | null | undefined): ValueType | null {
  if (!semanticType) return null;
  if (semanticType.startsWith('money:')) return 'money';
  return isOneOf(VALUE_TYPES, semanticType) ? semanticType : null;
}

const clip = (s: string) => s.length > 200 ? s.slice(0, 200) : s;
/** `{num, text, unit}` projection for sorting and cross-tender queries. Units are only those the value states. */
export function sortKey(valueType: ValueType, value: unknown): SortKey {
  const none: SortKey = { num: null, text: null, unit: null };
  if (value === null || value === undefined) return none;
  const v = value as any;
  switch (valueType) {
    case 'money': case 'money_range': return { num: v.upper ?? v.lower ?? null, text: null, unit: v.currency ?? null };
    case 'duration': return v.months != null ? { num: v.months, text: null, unit: 'month' } : { num: v.amount ?? null, text: null, unit: effectiveDurationUnit(v) };
    case 'date': {
      const at = v.iso ? Date.parse(v.iso) : v.date ? Date.parse(`${v.date}T00:00:00Z`) : NaN;
      return { num: Number.isFinite(at) ? at : null, text: v.date ?? null, unit: null };
    }
    case 'enum': return { num: null, text: v.option ?? (typeof v.raw === 'string' ? clip(normText(v.raw)) : null), unit: null };
    case 'boolean_conditional': return { num: v.answer === true ? 1 : v.answer === false ? 0 : v.answer === 'conditional' ? 0.5 : null, text: v.answer === 'conditional' ? 'conditional' : v.answer === true ? 'yes' : v.answer === false ? 'no' : null, unit: null };
    case 'percent': return { num: typeof v.pct === 'number' ? v.pct : null, text: null, unit: '%' };
    case 'list': return { num: Array.isArray(v.items) ? v.items.length : null, text: Array.isArray(v.items) ? clip(v.items.map((i: ListItem) => normText(i.text)).join('; ')) : null, unit: null };
    case 'text': return { num: null, text: typeof value === 'string' ? clip(normText(value)) : null, unit: null };
    case 'contact': return { num: null, text: v.name ? clip(normText(v.name)) : v.email ? clip(v.email.toLowerCase()) : null, unit: null };
    case 'number': return { num: typeof v.n === 'number' ? v.n : null, text: null, unit: v.unit ?? null };
  }
}

/**
 * Comparison identity without source wording: two observations with the same identity agree.
 * Dates compare by instant (or calendar date), money by bounds/currency/basis/tax basis, text case-
 * and whitespace-insensitively.
 */
export function valueIdentity(valueType: ValueType, value: unknown): string {
  if (value === null || value === undefined) return '∅';
  const v = value as any;
  switch (valueType) {
    case 'money': case 'money_range': return JSON.stringify([v.lower ?? null, v.upper ?? null, v.currency ?? null, v.basis ?? 'unknown', v.taxBasis ?? 'unknown']);
    case 'duration': {
      const duration = effectiveDuration(v), extensions = Array.isArray(duration.extensions) ? duration.extensions : [];
      return JSON.stringify([duration.amount ?? null, effectiveDurationUnit(duration), extensions.map(e => [e.amount, e.unit])]);
    }
    case 'date': return v.iso ? `i:${v.iso}` : v.date ? `d:${v.date}` : `r:${normText(String(v.raw ?? ''))}`;
    case 'enum': return v.option ? `o:${v.option}` : `r:${normText(String(v.raw ?? ''))}`;
    case 'boolean_conditional': return JSON.stringify([v.answer, v.condition ? normText(v.condition) : null]);
    case 'percent': return JSON.stringify([v.pct, v.of ? normText(v.of) : null]);
    case 'list': return JSON.stringify((v.items ?? []).map((i: ListItem) => [normText(i.text), i.qualifier ? normText(i.qualifier) : null]));
    case 'text': return typeof value === 'string' ? normText(value).replace(/[.;:,]+$/, '') : JSON.stringify(value);
    case 'contact': return JSON.stringify([v.name && normText(v.name), v.email && v.email.toLowerCase(), v.phone && String(v.phone).replace(/\D/g, '')]);
    case 'number': return JSON.stringify([v.n, v.unit ? normText(v.unit) : null]);
  }
}
