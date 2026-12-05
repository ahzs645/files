/**
 * Tolerant validation of model stage outputs (CONTRACT §4). Parses fenced JSON strings or objects,
 * checks enums/types, and drops invalid items into `issues[]` with reasons instead of throwing.
 * Never invents fields: absent optional values become null; required evidence (quotes) is never
 * synthesised. No cap on requirement or fact counts.
 */
import {
  DATE_PRECISIONS, FACT_FIELD_KEYS, FACT_SEMANTIC_TYPES, MODEL_FACT_STATUSES, REQUIREMENT_CATEGORIES,
  REQUIREMENT_STRENGTHS, TRIAGE_CLASSIFICATIONS, TRIAGE_RELEVANCE, isOneOf,
  type DatePrecision, type FactFieldKey, type FactSemanticType, type ModelFactStatus, type MoneyValue,
  type RequirementCategory, type RequirementStrength, type TriageClassification, type TriageRelevance,
} from './contracts';
import { VALUE_TYPES, validateMoneyValue, validateTyped, valueTypeOfSemantic, type FieldDefLike, type ValueType } from './values';
import { humanizeFieldKey, normalizeFieldKey, resolveFieldKey, type RegistryEntry } from './registry';

export interface ValidationIssue {
  /** JSON-path-like location, e.g. `requirements[3].strength`. */
  path: string;
  /** `error` = item dropped (or whole output unusable); `warning` = item kept with a normalized value. */
  severity: 'error' | 'warning';
  message: string;
  /** The offending raw item for dropped entries (kept for authorized debugging, never promoted). */
  item?: unknown;
}

export interface ExtractedRequirement {
  text: string;
  strength: RequirementStrength;
  category: RequirementCategory;
  actor: string | null;
  requiredBy: string | null;
  condition: string | null;
  lot: string | null;
  quote: string;
}

export interface DateFactValue { raw: string; precision: DatePrecision }

export interface ExtractedFact {
  /** v1: one of `FACT_FIELD_KEYS`. v2: a registry key, or the normalised proposed key of a new (discovered) field. */
  fieldKey: FactFieldKey | (string & {});
  /** v1 semantic type; v2 facts use the legacy money kind of their field when it has one, else the value type. */
  semanticType: FactSemanticType | ValueType;
  status: ModelFactStatus;
  /** MoneyValue for `money:*`, DateFactValue for v1 `date`, typed value (values.ts) for v2; null when explicitly absent. */
  value: MoneyValue | DateFactValue | unknown;
  quote: string;
  /** v2 only: the value type the value was validated as. */
  valueType?: ValueType;
  /** v2 only: what distinguishes parallel values of one field (per_occurrence vs aggregate, lot, trade); not a conflict. */
  qualifier?: string | null;
  /** Present when the model proposed a field outside the registry (or a v1 key outside `FACT_FIELD_KEYS`). Never dropped. */
  proposedKey?: string;
  label?: string;
}

/** A registry definition as the v2 validator needs it (host rows or `FIELD_REGISTRY_SEED`). */
export type ExtractRegistryEntry = FieldDefLike & RegistryEntry;
export interface ExtractionValidationOptions {
  /** Field registry: switches fact validation to the v2 schema (registry keys, typed values, `fieldKey:"new"`). */
  registry?: readonly ExtractRegistryEntry[];
}

export interface ExtractionCoverage {
  /** False unless the model affirmatively reported complete coverage of the chunk. */
  complete: boolean;
  note: string | null;
}

export interface ExtractionValidation {
  /** False only when the output cannot be used at all (unparseable, wrong top-level shape). */
  ok: boolean;
  requirements: ExtractedRequirement[];
  facts: ExtractedFact[];
  coverage: ExtractionCoverage;
  issues: ValidationIssue[];
}

export interface TriageReason { text: string; quote: string | null }

export interface TriageOutput {
  classification: TriageClassification;
  relevance: TriageRelevance;
  workCategory: string | null;
  route: string | null;
  reasons: TriageReason[];
  missingInformation: string[];
  summary: string | null;
}

export interface TriageValidation {
  ok: boolean;
  triage: TriageOutput | null;
  issues: ValidationIssue[];
}

/** fieldKey → semantic types it may carry. An insurance field must never populate budget, etc. */
const FIELD_SEMANTICS: Partial<Record<FactFieldKey, readonly FactSemanticType[]>> = {
  budget: ['money:buyer_budget'],
  estimated_value: ['money:buyer_estimated_value'],
  insurance_limit: ['money:insurance_limit'],
  bid_security: ['money:bid_security'],
  closing_date: ['date'],
  questions_deadline: ['date'],
  site_visit: ['date', 'text'],
  contract_duration: ['duration', 'text'],
  buyer: ['text'],
  location: ['text'],
};

type Parsed = { ok: true; value: unknown } | { ok: false; message: string };

/** Parse a model response: object passthrough, or a JSON string optionally wrapped in ``` fences / prose. */
export function parseModelJson(raw: unknown): Parsed {
  if (raw !== null && typeof raw === 'object') return { ok: true, value: raw };
  if (typeof raw !== 'string') return { ok: false, message: `Expected a JSON object or string, received ${raw === null ? 'null' : typeof raw}.` };
  let text = raw.trim().replace(/^\uFEFF/, '');
  const fence = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/.exec(text);
  if (fence) text = fence[1]!.trim();
  const attempt = (candidate: string): Parsed => {
    try { return { ok: true, value: JSON.parse(candidate) }; } catch (error) { return { ok: false, message: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}` }; }
  };
  const direct = attempt(text);
  if (direct.ok) return direct;
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) {
    const embedded = attempt(text.slice(first, last + 1));
    if (embedded.ok) return embedded;
  }
  return direct;
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

function enumValue<T extends string>(values: readonly T[], raw: unknown): T | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  return isOneOf(values, v) ? v : null;
}

function nullableString(raw: unknown, path: string, issues: ValidationIssue[]): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    issues.push({ path, severity: 'warning', message: `Expected string or null; received ${typeof raw}. Stored as null.` });
    return null;
  }
  const v = raw.trim();
  return v ? v : null;
}

function requiredString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** Quotes are kept verbatim (not trimmed internally) so alignment can find the exact passage. */
function quoteString(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw : null;
}

function validateRequirement(item: unknown, path: string, issues: ValidationIssue[]): ExtractedRequirement | null {
  const drop = (message: string) => { issues.push({ path, severity: 'error', message, item }); return null; };
  if (!isRecord(item)) return drop('Requirement must be an object.');
  const text = requiredString(item.text);
  if (!text) return drop('Requirement text is missing or empty.');
  const strength = enumValue(REQUIREMENT_STRENGTHS, item.strength);
  if (!strength) return drop(`Unknown strength ${JSON.stringify(item.strength)}; expected ${REQUIREMENT_STRENGTHS.join('|')}.`);
  const quote = quoteString(item.quote);
  if (!quote) return drop('Requirement has no source quote; affirmative requirements need an exact passage.');
  let category = enumValue(REQUIREMENT_CATEGORIES, item.category);
  if (!category) {
    issues.push({ path: `${path}.category`, severity: 'warning', message: `Unknown category ${JSON.stringify(item.category)}; stored as other.` });
    category = 'other';
  }
  return {
    text, strength, category,
    actor: nullableString(item.actor, `${path}.actor`, issues),
    requiredBy: nullableString(item.requiredBy, `${path}.requiredBy`, issues),
    condition: nullableString(item.condition, `${path}.condition`, issues),
    lot: nullableString(item.lot, `${path}.lot`, issues),
    quote,
  };
}

function validateFact(item: unknown, path: string, issues: ValidationIssue[]): ExtractedFact | null {
  const drop = (message: string) => { issues.push({ path, severity: 'error', message, item }); return null; };
  if (!isRecord(item)) return drop('Fact must be an object.');
  const semanticType = enumValue(FACT_SEMANTIC_TYPES, item.semanticType);
  if (!semanticType) return drop(`Unknown semanticType ${JSON.stringify(item.semanticType)}.`);
  let fieldKey = enumValue(FACT_FIELD_KEYS, item.fieldKey);
  // An unknown key is stored as `other` (the v1 schema has no other place) but its key and label are kept.
  let proposed: { proposedKey: string; label: string } | null = null;
  if (!fieldKey) {
    const proposedKey = normalizeFieldKey(item.proposedKey) ?? normalizeFieldKey(item.fieldKey);
    issues.push({ path: `${path}.fieldKey`, severity: 'warning', message: `Unknown fieldKey ${JSON.stringify(item.fieldKey)}; stored as other${proposedKey ? ` with proposedKey ${proposedKey}` : ''}.` });
    if (proposedKey) proposed = { proposedKey, label: requiredString(item.label) ?? humanizeFieldKey(proposedKey) };
    fieldKey = 'other';
  }
  const allowed = FIELD_SEMANTICS[fieldKey];
  if (allowed && !allowed.includes(semanticType)) return drop(`fieldKey ${fieldKey} cannot carry semanticType ${semanticType}.`);
  const status = enumValue(MODEL_FACT_STATUSES, item.status);
  if (!status) return drop(`Unknown fact status ${JSON.stringify(item.status)}; a model may only report stated|explicitly_absent.`);
  const quote = quoteString(item.quote);
  if (!quote) return drop('Fact has no source quote; stated and explicitly absent facts both need an exact passage.');
  if (status === 'explicitly_absent') return { fieldKey, semanticType, status, value: null, quote, ...proposed };
  let value: unknown;
  if (semanticType.startsWith('money:')) {
    const warnings: string[] = [];
    const money = validateMoneyValue(item.value, warnings, `${path}.value`);
    for (const message of warnings) issues.push({ path: message.split(':')[0]!, severity: 'warning', message: message.slice(message.indexOf(':') + 1).trim() });
    if (typeof money === 'string') return drop(money);
    value = money;
  } else if (semanticType === 'date') {
    const raw = isRecord(item.value) ? item.value : null;
    const text = raw ? requiredString(raw.raw) : null;
    if (!raw || !text) return drop('Date value must be an object with a non-empty raw string.');
    let precision = enumValue(DATE_PRECISIONS, raw.precision);
    if (!precision) {
      issues.push({ path: `${path}.value.precision`, severity: 'warning', message: `Unknown precision ${JSON.stringify(raw.precision)}; stored as unknown.` });
      precision = 'unknown';
    }
    value = { raw: text, precision } satisfies DateFactValue;
  } else {
    if (item.value === undefined || item.value === null || (typeof item.value === 'string' && !item.value.trim())) return drop('Stated fact has no value.');
    value = item.value;
  }
  return { fieldKey, semanticType, status, value, quote, ...proposed };
}

/**
 * v2 fact (registry prompt). `fieldKey` is a registry key or alias, or `"new"` with
 * `{proposedKey, label, valueType}`; an unknown non-"new" key is treated as a proposal too (with a
 * warning) rather than collapsed into `other`. Values are checked with `validateTyped`; models never
 * create canonical fields (a proposal that matches a registry key or alias is stored under it).
 */
function validateFactV2(item: unknown, path: string, issues: ValidationIssue[], registry: readonly ExtractRegistryEntry[]): ExtractedFact | null {
  const drop = (message: string) => { issues.push({ path, severity: 'error', message, item }); return null; };
  const warn = (message: string, at = path) => issues.push({ path: at, severity: 'warning', message });
  if (!isRecord(item)) return drop('Fact must be an object.');
  const status = enumValue(MODEL_FACT_STATUSES, item.status ?? 'stated');
  if (!status) return drop(`Unknown fact status ${JSON.stringify(item.status)}; a model may only report stated|explicitly_absent.`);
  const quote = quoteString(item.quote);
  if (!quote) return drop('Fact has no source quote; stated and explicitly absent facts both need an exact passage.');
  const qualifier = nullableString(item.qualifier, `${path}.qualifier`, issues);
  const rawKey = typeof item.fieldKey === 'string' ? item.fieldKey.trim() : '';
  const isNew = rawKey.toLowerCase() === 'new';
  const byKey = new Map(registry.map(d => [d.key, d]));
  let target = isNew ? null : resolveFieldKey(registry, rawKey);
  let proposal: { proposedKey: string; label: string } | null = null;
  let def: FieldDefLike;
  if (!target) {
    const proposedKey = normalizeFieldKey(item.proposedKey) ?? (isNew ? null : normalizeFieldKey(rawKey));
    if (!proposedKey) return drop(isNew ? 'A new field needs a proposedKey (lower-case dotted snake case).' : `fieldKey ${JSON.stringify(item.fieldKey)} is not a usable key.`);
    if (!isNew) warn(`Unknown fieldKey ${JSON.stringify(item.fieldKey)}; kept as proposed field ${proposedKey}.`, `${path}.fieldKey`);
    const label = requiredString(item.label);
    if (!label) warn(`New field ${proposedKey} has no label; using ${JSON.stringify(humanizeFieldKey(proposedKey))}.`, `${path}.label`);
    proposal = { proposedKey, label: label ?? humanizeFieldKey(proposedKey) };
    target = resolveFieldKey(registry, proposedKey);
    if (target) warn(`Proposed field ${proposedKey} is registry field ${target.key}; stored there.`, `${path}.proposedKey`);
  }
  if (target) {
    def = byKey.get(target.key)!;
    if (target.status === 'retired') warn(`Field ${target.key} is retired; observation kept for history.`, `${path}.fieldKey`);
  } else {
    const valueType = enumValue(VALUE_TYPES, item.valueType) ?? valueTypeOfSemantic(typeof item.semanticType === 'string' ? item.semanticType : null);
    if (!valueType) return drop(`New field ${proposal!.proposedKey} needs a valueType (${VALUE_TYPES.join('|')}).`);
    def = { key: proposal!.proposedKey, label: proposal!.label, valueType };
  }
  // Legacy money kinds keep their guard: an insurance amount never populates a budget field.
  const semantics = def.config?.semanticTypes ?? [];
  const declared = typeof item.semanticType === 'string' ? item.semanticType.trim().toLowerCase() : null;
  if (declared && declared.startsWith('money:') && !semantics.includes(declared) && semantics.some(t => t.startsWith('money:'))) return drop(`fieldKey ${def.key} cannot carry semanticType ${declared}.`);
  const base = { fieldKey: def.key, status, quote, qualifier, ...proposal };
  if (status === 'explicitly_absent') return { ...base, semanticType: (semantics[0] as FactSemanticType | undefined) ?? def.valueType, valueType: def.valueType, value: null };
  const typed = validateTyped(def, item.value, item.valueType);
  if (!typed.ok) return drop(`${def.key}: ${typed.error}`);
  for (const message of typed.warnings) warn(message, `${path}.value`);
  const legacyMoney = typed.valueType === 'money' || typed.valueType === 'money_range' ? semantics.find(t => t.startsWith('money:')) : undefined;
  const semanticType = (legacyMoney ?? typed.valueType) as FactSemanticType | ValueType;
  return { ...base, semanticType, valueType: typed.valueType, value: typed.value };
}

/** Validate one extraction chunk output (CONTRACT §4 Extract). With `options.registry`, facts follow the v2 schema. */
export function validateExtractionOutput(raw: unknown, options: ExtractionValidationOptions = {}): ExtractionValidation {
  const issues: ValidationIssue[] = [];
  const empty = (message: string): ExtractionValidation => ({ ok: false, requirements: [], facts: [], coverage: { complete: false, note: null }, issues: [...issues, { path: '$', severity: 'error', message }] });
  const parsed = parseModelJson(raw);
  if (!parsed.ok) return empty(parsed.message);
  const output = parsed.value;
  if (!isRecord(output)) return empty('Extraction output must be a JSON object.');
  if (output.requirements !== undefined && !Array.isArray(output.requirements)) return empty('requirements must be an array.');
  if (output.facts !== undefined && !Array.isArray(output.facts)) return empty('facts must be an array.');
  if (output.requirements === undefined && output.facts === undefined) return empty('Output has neither requirements nor facts.');
  if (output.requirements === undefined) issues.push({ path: 'requirements', severity: 'warning', message: 'requirements missing; treated as zero extracted items (not a verified absence).' });
  if (output.facts === undefined) issues.push({ path: 'facts', severity: 'warning', message: 'facts missing; treated as zero extracted items.' });

  const requirements: ExtractedRequirement[] = [];
  ((output.requirements as unknown[] | undefined) ?? []).forEach((item, i) => {
    const valid = validateRequirement(item, `requirements[${i}]`, issues);
    if (valid) requirements.push(valid);
  });
  const facts: ExtractedFact[] = [];
  ((output.facts as unknown[] | undefined) ?? []).forEach((item, i) => {
    const valid = options.registry ? validateFactV2(item, `facts[${i}]`, issues, options.registry) : validateFact(item, `facts[${i}]`, issues);
    if (valid) facts.push(valid);
  });

  let coverage: ExtractionCoverage = { complete: false, note: null };
  if (isRecord(output.coverage)) {
    if (typeof output.coverage.complete !== 'boolean') issues.push({ path: 'coverage.complete', severity: 'warning', message: 'coverage.complete is not a boolean; treated as incomplete.' });
    coverage = { complete: output.coverage.complete === true, note: nullableString(output.coverage.note, 'coverage.note', issues) };
  } else {
    issues.push({ path: 'coverage', severity: 'warning', message: 'coverage missing; chunk treated as incompletely covered.' });
  }
  return { ok: true, requirements, facts, coverage, issues };
}

/** Validate a notice-only triage output (CONTRACT §4 Triage). */
export function validateTriageOutput(raw: unknown): TriageValidation {
  const issues: ValidationIssue[] = [];
  const fail = (message: string): TriageValidation => ({ ok: false, triage: null, issues: [...issues, { path: '$', severity: 'error', message }] });
  const parsed = parseModelJson(raw);
  if (!parsed.ok) return fail(parsed.message);
  const output = parsed.value;
  if (!isRecord(output)) return fail('Triage output must be a JSON object.');
  const classification = enumValue(TRIAGE_CLASSIFICATIONS, output.classification);
  if (!classification) return fail(`Unknown classification ${JSON.stringify(output.classification)}; expected ${TRIAGE_CLASSIFICATIONS.join('|')}.`);
  let relevance = enumValue(TRIAGE_RELEVANCE, output.relevance);
  if (!relevance) {
    issues.push({ path: 'relevance', severity: 'warning', message: `Unknown relevance ${JSON.stringify(output.relevance)}; stored as unknown.` });
    relevance = 'unknown';
  }
  const reasons: TriageReason[] = [];
  if (output.reasons !== undefined && !Array.isArray(output.reasons)) issues.push({ path: 'reasons', severity: 'warning', message: 'reasons is not an array; ignored.' });
  (Array.isArray(output.reasons) ? output.reasons : []).forEach((item, i) => {
    const path = `reasons[${i}]`;
    if (typeof item === 'string' && item.trim()) { reasons.push({ text: item.trim(), quote: null }); return; }
    const text = isRecord(item) ? requiredString(item.text) : null;
    if (!isRecord(item) || !text) { issues.push({ path, severity: 'error', message: 'Reason must have non-empty text.', item }); return; }
    reasons.push({ text, quote: quoteString(item.quote) });
  });
  const missingInformation: string[] = [];
  if (output.missingInformation !== undefined && !Array.isArray(output.missingInformation)) issues.push({ path: 'missingInformation', severity: 'warning', message: 'missingInformation is not an array; ignored.' });
  (Array.isArray(output.missingInformation) ? output.missingInformation : []).forEach((item, i) => {
    const text = requiredString(item);
    if (text) missingInformation.push(text);
    else issues.push({ path: `missingInformation[${i}]`, severity: 'error', message: 'Missing-information entries must be non-empty strings.', item });
  });
  return {
    ok: true,
    triage: {
      classification, relevance,
      workCategory: nullableString(output.workCategory, 'workCategory', issues),
      route: nullableString(output.route, 'route', issues),
      reasons, missingInformation,
      summary: nullableString(output.summary, 'summary', issues),
    },
    issues,
  };
}
