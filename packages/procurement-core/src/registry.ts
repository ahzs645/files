/**
 * Field registry (CONTRACT §1 `registry.ts`): the seed of canonical field definitions, key
 * normalisation and alias resolution, source ranking for addenda, and portal comparison. The host
 * stores the registry in `procurement_field_defs` (migration v3, seeded from a frozen copy of
 * `FIELD_REGISTRY_SEED`); models may only propose `discovered` keys, never canonical ones.
 */
import { FACT_FIELD_KEYS, isOneOf, type FactFieldKey } from './contracts';
import { calendarDateInZone, DEFAULT_DEADLINE_ZONE, parseDeadline } from './dates';
import { parseMoney } from './money';
import type { FieldConfig, ValueType } from './values';

export const FIELD_DEF_STATUSES = ['canonical', 'discovered', 'merged', 'retired'] as const;
export type FieldDefStatus = (typeof FIELD_DEF_STATUSES)[number];

/** Resolved-value states (`procurement_field_values.state`). */
export const FIELD_VALUE_STATES = ['resolved', 'superseded_resolved', 'conflicting', 'not_found', 'explicitly_absent'] as const;
export type FieldValueState = (typeof FIELD_VALUE_STATES)[number];

export const DISCREPANCY_STATES = ['match', 'differs', 'portal_missing', 'docs_missing', 'not_comparable'] as const;
export type DiscrepancyState = (typeof DISCREPANCY_STATES)[number];

export const PORTAL_COMPARES = ['date_instant', 'money', 'boolean', 'text_norm'] as const;
export type PortalCompare = (typeof PORTAL_COMPARES)[number];

export const FIELD_GROUPS = ['schedule', 'commercial', 'insurance', 'security', 'term', 'eligibility', 'evaluation', 'scope', 'parties', 'other'] as const;
export type FieldGroup = (typeof FIELD_GROUPS)[number];

/** Where the portal metadata (`records.data`) states the same field, and how to compare it. */
export interface PortalBinding { fields: string[]; compare: PortalCompare }

export interface FieldDefSeed {
  key: string;
  label: string;
  description: string;
  valueType: ValueType;
  config: FieldConfig;
  groupKey: FieldGroup;
  portalBinding: PortalBinding | null;
  aliases: string[];
}

const def = (key: string, label: string, valueType: ValueType, groupKey: FieldGroup, description: string, extra: Partial<Pick<FieldDefSeed, 'config' | 'portalBinding' | 'aliases'>> = {}): FieldDefSeed =>
  ({ key, label, description, valueType, groupKey, config: extra.config ?? {}, portalBinding: extra.portalBinding ?? null, aliases: extra.aliases ?? [] });

/**
 * Canonical fields. The first eleven are the v1 `FACT_FIELD_KEYS`, 1:1, so every stored fact keeps a
 * definition. Order is stable (it is the order of the registry prefix in the extract v2 prompt).
 */
export const FIELD_REGISTRY_SEED: readonly FieldDefSeed[] = [
  def('closing_date', 'Closing date', 'date', 'schedule', 'When submissions close, as stated (keep the time and zone words).', { config: { semanticTypes: ['date'] }, portalBinding: { fields: ['closingAt', 'closingDate', 'closingDateText'], compare: 'date_instant' }, aliases: ['closing_datetime', 'closing_date_time', 'closing_time', 'submission_deadline', 'tender_closing'] }),
  def('budget', 'Buyer budget', 'money', 'commercial', 'Budget the buyer discloses for this work (never an insurance limit or a historic award).', { config: { semanticTypes: ['money:buyer_budget'], acceptTypes: ['money_range'] }, aliases: ['budget.amount', 'buyer_budget'] }),
  def('estimated_value', 'Estimated contract value', 'money', 'commercial', 'Estimated value of the contract as stated by the buyer.', { config: { semanticTypes: ['money:buyer_estimated_value'], acceptTypes: ['money_range'] }, aliases: ['budget.estimated_value', 'estimated_contract_value', 'contract_value'] }),
  def('insurance_limit', 'Insurance limit (unspecified)', 'money', 'insurance', 'An insurance limit whose coverage type is not one of the insurance.* fields.', { config: { semanticTypes: ['money:insurance_limit'] } }),
  def('bid_security', 'Bid security', 'money', 'security', 'Bid security amount (legacy key; prefer security.bid_bond).', { config: { semanticTypes: ['money:bid_security'] } }),
  def('contract_duration', 'Contract duration', 'duration', 'term', 'Overall contract duration as stated; use term.initial and term.extensions when the tender states them separately.', { config: { semanticTypes: ['duration', 'text'], acceptTypes: ['text'] }, aliases: ['contract_term', 'contract_length'] }),
  def('site_visit', 'Site visit date', 'date', 'schedule', 'When the site visit or pre-bid meeting takes place.', { config: { semanticTypes: ['date', 'text'], acceptTypes: ['text'] }, aliases: ['site_visit_date', 'site_meeting_date', 'pre_bid_meeting_date'] }),
  def('questions_deadline', 'Questions deadline', 'date', 'schedule', 'Last time bidders may submit questions.', { config: { semanticTypes: ['date'], acceptTypes: ['text'] }, aliases: ['question_deadline', 'enquiry_deadline', 'inquiry_deadline', 'questions_due'] }),
  def('buyer', 'Buyer', 'text', 'parties', 'Organisation issuing the opportunity.', { config: { semanticTypes: ['text'] }, portalBinding: { fields: ['issuedBy', 'buyerDisplayName', 'buyer', 'organization'], compare: 'text_norm' }, aliases: ['issuing_organization', 'owner'] }),
  def('location', 'Work location', 'text', 'scope', 'Where the work or delivery takes place.', { config: { semanticTypes: ['text'] }, aliases: ['scope.location', 'work_location', 'delivery_location', 'site_location'] }),
  def('other', 'Other', 'text', 'other', 'Legacy catch-all for facts without a field (v1 only).', { config: { semanticTypes: ['text', 'date', 'duration'] } }),
  def('insurance.cgl', 'Commercial general liability', 'money', 'insurance', 'CGL limit; qualifier per_occurrence or aggregate.', { config: { qualifiers: ['per_occurrence', 'aggregate'] }, aliases: ['insurance.cgl.per_occurrence', 'insurance.cgl.aggregate', 'insurance.general_liability', 'cgl', 'commercial_general_liability'] }),
  def('insurance.auto', 'Automobile liability', 'money', 'insurance', 'Automobile liability limit.', { aliases: ['insurance.automobile', 'insurance.auto_liability', 'automobile_liability'] }),
  def('insurance.professional', 'Professional liability', 'money', 'insurance', 'Professional / errors and omissions liability limit.', { config: { qualifiers: ['per_claim', 'aggregate'] }, aliases: ['insurance.professional_liability', 'insurance.errors_omissions', 'professional_liability'] }),
  def('insurance.pollution', 'Pollution liability', 'money', 'insurance', 'Pollution / environmental impairment liability limit.', { config: { acceptTypes: ['boolean_conditional', 'text'] }, aliases: ['insurance.environmental', 'pollution_liability'] }),
  def('insurance.cyber', 'Cyber liability', 'money', 'insurance', 'Cyber / privacy liability limit.', { aliases: ['insurance.cyber_liability', 'cyber_liability'] }),
  def('security.bid_bond', 'Bid security (bond/deposit)', 'percent', 'security', 'Bid bond or deposit, as a percent of the bid or an amount.', { config: { acceptTypes: ['money', 'boolean_conditional'] }, aliases: ['bid_bond', 'bid_deposit', 'security.bid'] }),
  def('security.performance_bond', 'Performance security', 'percent', 'security', 'Performance bond or security, as a percent of the contract or an amount.', { config: { acceptTypes: ['money', 'boolean_conditional'] }, aliases: ['performance_security', 'performance_bond'] }),
  def('security.labour_material_bond', 'Labour and material payment bond', 'percent', 'security', 'Labour and material payment bond, as a percent or an amount.', { config: { acceptTypes: ['money', 'boolean_conditional'] }, aliases: ['labour_material_payment_security', 'labour_and_material_bond', 'labour_material_bond', 'labor_material_bond'] }),
  def('holdback', 'Holdback', 'percent', 'commercial', 'Holdback retained from progress payments.', { aliases: ['holdback.percent', 'holdback_percent', 'retainage'] }),
  def('term.initial', 'Initial term', 'duration', 'term', 'Initial contract term, without extensions.', { aliases: ['initial_term'] }),
  def('term.extensions', 'Extension options', 'duration', 'term', 'Optional extension or renewal periods (put each period in extensions).', { config: { acceptTypes: ['list', 'text'] }, aliases: ['extension_options', 'renewal_options', 'term.renewals'] }),
  def('site_meeting', 'Site meeting', 'enum', 'schedule', 'Whether a site meeting or pre-bid meeting is mandatory, optional or not held.', { config: { options: ['mandatory', 'optional', 'none'] }, aliases: ['pre_bid_meeting', 'site_meeting.status', 'information_meeting'] }),
  def('wsbc_clearance', 'WorkSafeBC clearance', 'boolean_conditional', 'eligibility', 'Whether WorkSafeBC registration / clearance letter is required.', { aliases: ['insurance.worksafebc', 'worksafebc', 'wcb_clearance', 'worksafebc_clearance'] }),
  def('cor_required', 'COR required', 'boolean_conditional', 'eligibility', 'Whether a Certificate of Recognition (COR) or equivalent safety certification is required.', { aliases: ['safety.cor_required', 'cor', 'certificate_of_recognition'] }),
  def('evaluation.weights', 'Evaluation weights', 'list', 'evaluation', 'Evaluation criteria with their weights (qualifier = weight as stated).', { aliases: ['evaluation.criteria', 'evaluation_criteria', 'evaluation_weights'] }),
  def('evaluation.price_weight', 'Price weight', 'percent', 'evaluation', 'Share of the evaluation given to price.', { aliases: ['price_weight', 'evaluation.price'] }),
  def('pricing_basis', 'Pricing basis', 'enum', 'commercial', 'How bidders must price the work.', { config: { options: ['lump_sum', 'unit_price', 'hourly_rate', 'cost_plus', 'fixed_fee', 'mixed'] }, aliases: ['pricing.basis', 'pricing_method', 'price_basis'] }),
  def('trade_agreements', 'Trade agreements', 'list', 'eligibility', 'Trade agreements the procurement is subject to (CFTA, NWPTA, CETA, …).', { aliases: ['trade_agreement', 'applicable_trade_agreements'] }),
  def('work_type', 'Work type', 'enum', 'scope', 'Kind of work being procured.', { config: { options: ['construction', 'consulting', 'professional_services', 'goods', 'services', 'maintenance', 'it', 'other'] }, aliases: ['work_category', 'procurement_type'] }),
  def('references.scoring', 'References', 'text', 'evaluation', 'How many references are required and how they are scored.', { config: { acceptTypes: ['number', 'boolean_conditional', 'list'] }, aliases: ['submission.references_required', 'references', 'references_required'] }),
  def('credentials', 'Credentials and licences', 'list', 'eligibility', 'Required licences, certifications or registrations (qualifier partner_can_satisfy when a partner may hold it).', { config: { itemQualifiers: ['partner_can_satisfy'] }, aliases: ['licences_certifications', 'licenses_certifications', 'certifications', 'licences'] }),
  def('budget.source', 'Budget source', 'text', 'commercial', 'Funding source or program behind the budget.', { aliases: ['funding_source', 'funding_program'] }),
  def('incumbent', 'Incumbent', 'text', 'parties', 'Current or previous contractor, when stated.', { aliases: ['incumbent_contractor', 'current_contractor'] }),
  def('experience.similar_projects', 'Similar project experience', 'text', 'eligibility', 'Required experience with similar projects (count, size, years).', { config: { acceptTypes: ['number', 'list'] }, aliases: ['experience', 'similar_experience', 'experience_requirements'] }),
];

/** v1 fact keys keep their own definitions (1:1). */
export const LEGACY_FIELD_KEYS: readonly FactFieldKey[] = FACT_FIELD_KEYS;
export const isLegacyFieldKey = (key: unknown): key is FactFieldKey => isOneOf(FACT_FIELD_KEYS, key);

/** Lower-case dotted snake key (`insurance.cgl`), or null when nothing usable remains. Max 80 characters. */
export function normalizeFieldKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const key = raw.normalize('NFKC').trim().toLowerCase()
    .replace(/[^a-z0-9._]+/g, '_').replace(/_*\._*/g, '.').replace(/\.{2,}/g, '.').replace(/_{2,}/g, '_')
    .replace(/^[._]+|[._]+$/g, '');
  return key && key.length <= 80 && /^[a-z]/.test(key) ? key : null;
}
export const humanizeFieldKey = (key: string) => key.split('.').map(part => part.replace(/_/g, ' ')).join(' — ').replace(/^./, c => c.toUpperCase());

export interface RegistryEntry { key: string; status: FieldDefStatus; mergedInto?: string | null; aliases?: readonly string[] }
/**
 * Resolves a raw key against the registry: direct key, then alias; `merged` definitions follow
 * `mergedInto` (cycles stop). Returns the final key and the definition status, or null when unknown.
 */
export function resolveFieldKey(entries: readonly RegistryEntry[], raw: unknown): { key: string; status: FieldDefStatus; via: 'key' | 'alias' } | null {
  const key = normalizeFieldKey(raw);
  if (!key) return null;
  const byKey = new Map(entries.map(e => [e.key, e]));
  let entry = byKey.get(key), via: 'key' | 'alias' = 'key';
  if (!entry) {
    entry = entries.find(e => e.status !== 'retired' && (e.aliases ?? []).some(a => normalizeFieldKey(a) === key));
    via = 'alias';
  }
  const seen = new Set<string>();
  while (entry && entry.status === 'merged' && entry.mergedInto && !seen.has(entry.key)) {
    seen.add(entry.key);
    entry = byKey.get(entry.mergedInto) ?? entry;
    if (seen.has(entry.key)) break;
  }
  return entry ? { key: entry.key, status: entry.status, via } : null;
}

/**
 * Registry block for the extract v2 prompt: canonical, non-legacy-catch-all fields only, in the given
 * order, one line each. Discovered fields are left out so the prompt (and its cache/stage key) changes
 * only when a person promotes, merges or retires a field.
 */
export function renderRegistryPrompt(defs: ReadonlyArray<{ key: string; label: string; description?: string | null; valueType: ValueType; config?: FieldConfig | null; status?: FieldDefStatus }>): string {
  return defs.filter(d => (d.status ?? 'canonical') === 'canonical' && d.key !== 'other').map(d => {
    const types = [d.valueType, ...(d.config?.acceptTypes ?? []).filter(t => t !== d.valueType)].join('|');
    const options = d.config?.options?.length ? ` options: ${d.config.options.join(', ')}.` : '';
    const qualifiers = d.config?.qualifiers?.length ? ` qualifiers: ${d.config.qualifiers.join(', ')}.` : '';
    return `- ${d.key} (${types}) — ${d.label}${d.description ? `: ${d.description}` : ''}${options}${qualifiers}`;
  }).join('\n');
}

// ---- Source roles and ranks -------------------------------------------------------------------
export const DOC_ROLES = ['notice', 'base', 'addendum', 'qa', 'form', 'drawing', 'specs', 'contract_terms', 'appendix'] as const;
export type DocRole = (typeof DOC_ROLES)[number];
export interface SourceDocumentClass { docRole: DocRole; addendumNo: number | null; issuedAt: string | null }

const ADDENDUM = /\b(?:addendum|addenda|amendment)\b\s*(?:no\.?|number|#)?\s*#?\s*0*(\d{1,3})\b/i;
const QA = /\bQ\s*&\s*A\b(?:\s*(?:no\.?|#)?\s*0*(\d{1,3})\b)?/i;
/**
 * Role and addendum ordinal from a source's file name (deterministic; no model). Addenda/amendments and
 * numbered Q&A rank above the base documents so a later addendum supersedes an earlier statement.
 */
export function classifySourceDocument(name: string, kind: 'notice' | 'document' = 'document'): SourceDocumentClass {
  if (kind === 'notice') return { docRole: 'notice', addendumNo: null, issuedAt: null };
  const date = /\b(20\d{2})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])\b/.exec(name);
  const issuedAt = date ? `${date[1]}-${date[2]}-${date[3]}` : null;
  const addendum = ADDENDUM.exec(name);
  if (addendum) return { docRole: 'addendum', addendumNo: Number(addendum[1]), issuedAt };
  if (/\b(addendum|addenda|amendment)\b/i.test(name)) return { docRole: 'addendum', addendumNo: null, issuedAt };
  const qa = QA.exec(name);
  if (qa) return { docRole: 'qa', addendumNo: qa[1] ? Number(qa[1]) : null, issuedAt };
  const role: DocRole = /\b(drawings?|IFT|IFC)\b/i.test(name) ? 'drawing'
    : /\b(specimen|terms and conditions|standard contract|schedule [a-z]\b|general conditions)\b/i.test(name) ? 'contract_terms'
    : /\b(specifications?|specs?)\b/i.test(name) ? 'specs'
    : /\b(form|declaration|questionnaire|pricing|registration)\b/i.test(name) ? 'form'
    : /\b(appendix|appendices|attachment)\b/i.test(name) ? 'appendix'
    : 'base';
  return { docRole: role, addendumNo: null, issuedAt };
}
/** 0 notice, 1 base documents, 2+ addenda (1 + ordinal; an unnumbered addendum ranks 2). */
export function sourceRank(c: Pick<SourceDocumentClass, 'docRole' | 'addendumNo'>): number {
  if (c.docRole === 'notice') return 0;
  if (c.docRole === 'addendum' || c.docRole === 'qa') return 1 + Math.max(1, c.addendumNo ?? 1);
  return 1;
}

// ---- Portal comparison -----------------------------------------------------------------------
/** First non-empty scalar among the binding's fields in `records.data`. */
export function portalValue(binding: PortalBinding | null | undefined, data: Record<string, unknown> | null | undefined): string | null {
  if (!binding || !data) return null;
  for (const field of binding.fields) {
    const v = data[field];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
  }
  return null;
}
const norm = (s: string) => s.normalize('NFKC').toLowerCase().replace(/&amp;/g, '&').replace(/[^a-z0-9]+/g, ' ').trim();
/**
 * Compares the resolved document value with the portal value. Dates compare as instants when both
 * carry a time, else as calendar dates in America/Vancouver (BC Bid publishes Pacific Time).
 */
export function comparePortal(binding: PortalBinding, portal: string | null, valueType: ValueType | null, value: unknown, state: FieldValueState | null): DiscrepancyState {
  const hasDocs = state === 'resolved' || state === 'superseded_resolved';
  if (!portal) return hasDocs ? 'portal_missing' : 'not_comparable';
  if (!hasDocs) return state === 'conflicting' ? 'not_comparable' : 'docs_missing';
  const v = value as any;
  switch (binding.compare) {
    case 'date_instant': {
      if (valueType !== 'date' || !v) return 'not_comparable';
      const p = parseDeadline(portal, { defaultZone: DEFAULT_DEADLINE_ZONE });
      if (p.precision === 'unknown' || (v.precision ?? 'unknown') === 'unknown') return 'not_comparable';
      if (p.precision === 'instant' && v.precision === 'instant' && p.iso && v.iso) return Date.parse(p.iso) === Date.parse(v.iso) ? 'match' : 'differs';
      const day = (x: any) => x.precision === 'instant' && x.iso ? calendarDateInZone(x.iso, DEFAULT_DEADLINE_ZONE) : x.date;
      const a = day(p), b = day(v);
      return a && b ? (a === b ? 'match' : 'differs') : 'not_comparable';
    }
    case 'money': {
      if ((valueType !== 'money' && valueType !== 'money_range') || !v) return 'not_comparable';
      const p = parseMoney(portal);
      if (!p) return 'not_comparable';
      if (p.currency && v.currency && p.currency !== v.currency) return 'differs';
      return p.lower === v.lower && p.upper === v.upper ? 'match' : 'differs';
    }
    case 'boolean': {
      if (valueType !== 'boolean_conditional' || !v) return 'not_comparable';
      const p = /^(yes|true|y|required)$/i.test(portal) ? true : /^(no|false|n|not required)$/i.test(portal) ? false : null;
      if (p === null || v.answer === 'conditional') return 'not_comparable';
      return p === v.answer ? 'match' : 'differs';
    }
    case 'text_norm': {
      if (valueType !== 'text' || typeof value !== 'string') return 'not_comparable';
      const a = norm(portal), b = norm(value);
      return a && b && (a === b || a.includes(b) || b.includes(a)) ? 'match' : 'differs';
    }
  }
}
