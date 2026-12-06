/**
 * Extract-stage triage (CONTRACT §1 `triage.ts`): deterministic, versioned decisions taken before any
 * model call. (1) Document roles from the file name, media type, simple text cues and the notice's
 * amendment list; (2) the record's work type from the notice's own fields; (3) which chunks of drawings
 * and specifications are worth a model call (a keyword sieve). No model, no I/O. Each part carries a
 * version that the host puts in the extract stage key, so a changed rule never reuses an older result.
 */
import type { DocRole, FieldGroup, SourceDocumentClass } from './registry';

// ---- Document roles ------------------------------------------------------------------------------
export const DOC_ROLE_VERSION = 'doc-role-v4';

/** One row of the notice's amendment history (BC Bid "Addenda" tab). */
export interface NoticeAmendment { number: number; reason: string; issuedAt: string | null }
export interface DocumentRoleInput {
  name: string;
  kind?: 'notice' | 'document';
  mediaType?: string | null;
  /** Extracted text; only used to recognise drawings and specification sections in generically named files. */
  text?: string | null;
  /** `noticeAmendments(records.data)`: fills an addendum's issue date when the file name has none. */
  amendments?: readonly NoticeAmendment[];
}
export interface DocumentRole extends SourceDocumentClass {
  /** Human-readable reasons, in the order they were applied. */
  cues: string[];
}

const ADDENDUM = /\b(?:addendum|addenda|amendment)\s*(?:no\.?|number|#)?\s*#?\s*0*(\d{1,3})\b/i;
const ADDENDUM_PLAN = /^\s+attachment\s+[-–—]\s+(?:.*\s)?(?:ground plan|site(?: service)? plan|service location plan)\s*(?=[,–—-]|\.pdf\b|$)/i;
const QA = /\bQ\s*&\s*A\b(?:\s*(?:no\.?|#)?\s*0*(\d{1,3})\b)?/i;
/** Name rules in priority order. `explicit` base names are never re-read as drawings/specs from their text. */
const NAME_RULES: Array<[DocRole, RegExp, string]> = [
  ['qa', /\b(?:questions? (?:and|&) answers?|bidders'? questions|clarifications?)\b/i, 'questions and answers'],
  ['drawing', /\b(?:drawings?|dwgs?|IFT|IFC|issued for (?:tender|construction)|blueprints?|site plans?|plans? (?:and|&) profiles?|location map|key plan|maps?)\b/i, 'drawings'],
  ['specs', /\b(?:specifications?|specs?|technical requirements)\b/i, 'specifications'],
  ['contract_terms', /\b(?:specimen|terms (?:and|&) conditions|standard contract|general conditions|supplementary (?:general )?conditions|form of agreement|contract agreement|schedule [a-z])\b/i, 'contract terms'],
  ['form', /\b(?:forms?|declaration|questionnaire|pricing|price schedule|schedule of (?:quantities|prices)|SOQ|registration)\b/i, 'form'],
  ['appendix', /\b(?:appendix|appendices|attachment|annex|exhibit)\b/i, 'appendix'],
];
const EXPLICIT_BASE = /\b(?:tender|rfp|rfq|rfx|rfsq|rfi|itt|itq|nrfp|request for|invitation to|instructions?|conditions of tender|solicitation)\b/i;
const DRAWING_MEDIA = /^image\/|dwg|dxf|autocad/i;
const ISO_DAY = /\b(20\d{2})[ ._-](0[1-9]|1[0-2])[ ._-](0[1-9]|[12]\d|3[01])\b/;

/** Upper-case, sentence-poor text full of title-block words (drawing sets read as text). */
export function looksLikeDrawing(text: string): boolean {
  const words = text.match(/\S+/g) ?? [];
  if (words.length < 30) return false;
  const letters = words.filter(w => /\p{L}{2,}/u.test(w));
  const upper = letters.filter(w => !/\p{Ll}/u.test(w)).length / Math.max(1, letters.length);
  const sentences = (text.match(/\p{Ll}{3,}[.;:]\s/gu) ?? []).length * 1000 / words.length;
  const titleBlock = (text.match(/\b(?:DRAWING|DRAWN|CHECKED|DESIGNED|SCALE|REVISION|ISSUED FOR|SHEET|DWG|APPROVED|NOT FOR CONSTRUCTION|PROJECT NO)\b/g) ?? []).length;
  return upper >= 0.5 && sentences < 6 && titleBlock >= 5;
}
/** Specification sections (MasterFormat-style "Section 26 05 00" headers or PART 1/2/3 GENERAL/PRODUCTS/EXECUTION). */
export function looksLikeSpecifications(text: string): boolean {
  const sections = (text.match(/^\s*(?:SECTION\s+)?\d{2} ?\d{2} ?\d{2}(?:\.\d{2})?\b/gim) ?? []).length;
  const parts = (text.match(/\bPART\s+[123]\s*[-–—.:]?\s*(?:GENERAL|PRODUCTS|EXECUTION)\b/gi) ?? []).length;
  return parts >= 3 || (parts >= 2 && sections >= 2);
}

/** Amendment history rows from `records.data.addenda` (clean rows, and the old concatenated table text). */
export function noticeAmendments(data: Record<string, unknown> | null | undefined): NoticeAmendment[] {
  const rows = Array.isArray(data?.addenda) ? data!.addenda as unknown[] : [];
  const byNumber = new Map<number, NoticeAmendment>();
  const add = (number: number, reason: string, issuedAt: string | null) => { if (Number.isInteger(number) && number > 0 && !byNumber.has(number)) byNumber.set(number, { number, reason: reason.trim(), issuedAt }); };
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const title = typeof (row as any).title === 'string' ? (row as any).title as string : '', date = typeof (row as any).date === 'string' ? (row as any).date as string : '';
    const clean = /^Amendment (\d{1,3}):\s*(.*)$/s.exec(title);
    if (clean && !/reasonDate/.test(title)) { add(Number(clean[1]), clean[2]!, /^20\d{2}-\d{2}-\d{2}$/.test(date) ? date : null); continue; }
    // Older captures stored the whole "Amendment # | Amendment reason | Date & time" table as one title.
    const table = title.split('(Pacific Time)').slice(1).join(' ');
    for (const m of table.matchAll(/(\d{1,3})(\D[\s\S]*?)(20\d{2}-\d{2}-\d{2}) \d{1,2}:\d{2}:\d{2} [AP]M/g)) add(Number(m[1]), m[2]!.replace(/^[:\s#]+/, ''), m[3]!);
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/**
 * Role, addendum ordinal and issue date of one source (CONTRACT §1). Name rules win; a generically named
 * file (no explicit base/tender name) is read as a drawing or specification when its text says so. An
 * addendum without a date in its name takes the date the notice lists for that amendment number.
 */
export function classifyDocumentRole(input: DocumentRoleInput): DocumentRole {
  if (input.kind === 'notice') return { docRole: 'notice', addendumNo: null, issuedAt: null, cues: ['saved notice'] };
  const name = String(input.name ?? '').normalize('NFKC').replace(/_+/g, ' '), cues: string[] = [];
  const date = ISO_DAY.exec(name), named = date ? `${date[1]}-${date[2]}-${date[3]}` : null;
  const withDate = (docRole: DocRole, addendumNo: number | null): DocumentRole => {
    let issuedAt = named;
    if (!issuedAt && addendumNo != null && (docRole === 'addendum' || docRole === 'drawing')) {
      const listed = input.amendments?.find(a => a.number === addendumNo);
      if (listed?.issuedAt) { issuedAt = listed.issuedAt; cues.push(`notice lists amendment ${addendumNo} on ${listed.issuedAt}`); }
    }
    return { docRole, addendumNo, issuedAt, cues };
  };
  const addendum = ADDENDUM.exec(name);
  if (addendum && ADDENDUM_PLAN.test(name.slice(addendum.index + addendum[0].length))
    && !/\b(?:clarifications?|instructions?|requirements?|questions?|answers?)\b/i.test(name)) {
    cues.push('name: drawing attached to addendum');
    return withDate('drawing', Number(addendum[1]));
  }
  if (addendum) { cues.push(`name: addendum ${Number(addendum[1])}`); return withDate('addendum', Number(addendum[1])); }
  if (/\b(?:addendum|addenda|amendment)\b/i.test(name)) { cues.push('name: unnumbered addendum'); return withDate('addendum', null); }
  const qa = QA.exec(name);
  if (qa) { cues.push(`name: Q&A${qa[1] ? ` ${Number(qa[1])}` : ''}`); return withDate('qa', qa[1] ? Number(qa[1]) : null); }
  if (input.mediaType && DRAWING_MEDIA.test(input.mediaType)) { cues.push(`media type ${input.mediaType}`); return withDate('drawing', null); }
  for (const [role, re, label] of NAME_RULES) {
    if (!re.test(name)) continue;
    cues.push(`name: ${label}`);
    if (role !== 'appendix') return withDate(role, null);
    return fromText('appendix');
  }
  if (EXPLICIT_BASE.test(name)) { cues.push('name: main tender document'); return withDate('base', null); }
  return fromText('base');
  function fromText(role: DocRole): DocumentRole {
    const text = typeof input.text === 'string' ? input.text : '';
    if (text && looksLikeDrawing(text)) { cues.push('text: drawing title blocks (upper-case sheets, few sentences)'); return withDate('drawing', null); }
    if (text && looksLikeSpecifications(text)) { cues.push('text: specification sections (PART 1/2/3)'); return withDate('specs', null); }
    if (role === 'base') cues.push('default: base document');
    return withDate(role, null);
  }
}

// ---- Work type -----------------------------------------------------------------------------------
export const WORK_TYPES = ['construction', 'consulting', 'professional_services', 'goods', 'services', 'maintenance', 'it', 'other'] as const;
export type WorkType = (typeof WORK_TYPES)[number];
export const WORK_TYPE_VERSION = 'work-type-v1';
export const WORK_TYPE_CONFIDENCES = ['high', 'medium', 'low'] as const;
export type WorkTypeConfidence = (typeof WORK_TYPE_CONFIDENCES)[number];

export interface WorkTypeInput {
  title?: string | null;
  description?: string | null;
  noticeType?: string | null;
  issuer?: string | null;
  /** Commodity / category labels as published. */
  categories?: readonly string[];
  /** UNSPSC codes (8 digits); the first is treated as the main commodity when `mainCode` is absent. */
  codes?: readonly string[];
  mainCode?: string | null;
  /** CanadaBuys procurement category codes (CNST, GD, SRV, SRVTGD, …). */
  procurementCategories?: readonly string[];
  documentNames?: readonly string[];
}
export interface WorkTypeResult {
  version: typeof WORK_TYPE_VERSION;
  workType: WorkType;
  confidence: WorkTypeConfidence;
  /** Signals for the chosen type, strongest first, then the runner-up. */
  reasons: string[];
  scores: Record<WorkType, number>;
}

const KEYWORDS: Array<[WorkType, RegExp]> = [
  ['construction', /\b(?:construct\w*|renovat\w*|demolition|excavat\w*|earthworks?|paving|asphalt|watermains?|water main|sanitary sewer|storm ?sewer|culverts?|pump(?:ing)? station|booster station|lift station|reservoir|roofing|civil works|site works|tenant improvements?|building (?:addition|envelope)|seismic upgrade)\b/i],
  ['maintenance', /\b(?:maintenance|maintain\w*|repairs?|servicing|preventative|preventive|refurbish\w*)\b/i],
  ['consulting', /\b(?:consult\w*|engineering|design services|stud(?:y|ies)|assessments?|feasibility|inspections?|advisory|master plan|geotechnical|surveying|architect\w*|environmental (?:assessment|monitoring))\b/i],
  ['professional_services', /\b(?:professional services|legal|audit\w*|accounting|actuarial|apprais\w*|translation|recruit\w*|facilitation|marketing|communications services|human resources|insurance (?:broker\w*|services)|banking)\b/i],
  ['goods', /\b(?:supply(?: and deliver\w*)?|purchase|vehicles?|trucks?|forklifts?|equipment|furniture|materials|tires|uniforms|fuel)\b|\((?:one|two|three|\d+)\)/i],
  ['services', /\b(?:concessions?|catering|food services?|janitorial|cleaning|security guards?|towing|hauling|waste (?:collection|management)|transportation services|courier|printing|landscaping|snow (?:removal|clearing|plowing)|traffic control|cafeteria)\b/i],
  ['it', /\b(?:software|websites?|web ?site|saas|cloud|information technology|IT services|networks?|cyber\w*|ERP|CRM|database|application development|digital|hardware|computers?|laptops?|servers?|telecom\w*|GIS)\b/i],
];
/** UNSPSC segment/family → work type (segment 95 land and structures says nothing about the work). */
function unspscType(code: string): WorkType | null {
  if (!/^\d{8}$/.test(code)) return null;
  const segment = Number(code.slice(0, 2)), family = code.slice(0, 4);
  if (family === '7210') return 'maintenance';
  if (segment === 72) return 'construction';
  if (family === '8111' || family === '8116' || segment === 43) return 'it';
  if (family === '8010') return 'consulting';
  if (segment === 81) return 'consulting';
  if (segment === 80 || segment === 82 || segment === 84 || segment === 86) return 'professional_services';
  if ([70, 71, 73, 76, 77, 78, 83, 85, 90, 91, 92, 93, 94].includes(segment)) return 'services';
  if (segment >= 10 && segment <= 60) return 'goods';
  return null;
}
const CANADABUYS_CATEGORY: Record<string, WorkType[]> = { CNST: ['construction'], GD: ['goods'], SRV: ['services'], SRVTGD: ['services', 'goods'] };

/**
 * Deterministic work-type classification (`work-type-v1`) from the notice's own fields: title (weight 5),
 * description (2), main commodity code (3) and other codes (1 each, at most 2 per type), commodity labels
 * (2), CanadaBuys category (3), notice type (1), issuer (1) and document names (1 each, at most 2).
 * Confidence: high when the winner scores ≥ 6 and leads by ≥ 3; medium when it scores ≥ 3 and leads;
 * otherwise low. No signal at all → `other`, low.
 */
export function classifyWorkType(input: WorkTypeInput): WorkTypeResult {
  const scores = Object.fromEntries(WORK_TYPES.map(t => [t, 0])) as Record<WorkType, number>;
  const signals: Array<{ type: WorkType; weight: number; text: string }> = [];
  const add = (type: WorkType, weight: number, text: string) => { scores[type] += weight; signals.push({ type, weight, text }); };
  const keywords = (text: string | null | undefined, weight: number, where: string) => {
    if (!text) return;
    for (const [type, re] of KEYWORDS) {
      const found = [...new Set([...text.matchAll(new RegExp(re.source, 'gi'))].map(m => m[0]))].slice(0, 3);
      if (found.length) add(type, weight, `${where} mentions ${found.map(f => `“${f}”`).join(', ')}`);
    }
  };
  keywords(input.title, 5, 'title');
  keywords(input.description && input.description !== input.title ? input.description.slice(0, 4000) : null, 2, 'description');
  const labels = [...new Set((input.categories ?? []).map(c => c.trim()).filter(Boolean))];
  if (labels.length) {
    const seen = new Set<WorkType>();
    for (const label of labels) for (const [type, re] of KEYWORDS) {
      const m = re.exec(label);
      if (m && !seen.has(type)) { seen.add(type); add(type, 2, `commodity “${label}”`); }
    }
  }
  const codes = [...new Set((input.codes ?? []).filter(c => /^\d{8}$/.test(c)))], main = input.mainCode && /^\d{8}$/.test(input.mainCode) ? input.mainCode : codes[0];
  if (main) { const t = unspscType(main); if (t) add(t, 3, `main UNSPSC ${main}`); }
  const perType = new Map<WorkType, number>();
  for (const code of codes) {
    if (code === main || /0000$/.test(code)) continue; // segment/family roll-ups repeat the specific codes
    const t = unspscType(code);
    if (!t || (perType.get(t) ?? 0) >= 2) continue;
    perType.set(t, (perType.get(t) ?? 0) + 1); add(t, 1, `UNSPSC ${code}`);
  }
  for (const c of input.procurementCategories ?? []) for (const t of CANADABUYS_CATEGORY[c.replace(/^\*/, '').trim().toUpperCase()] ?? []) add(t, 3, `procurement category ${c}`);
  const type = input.noticeType ?? '';
  if (/\b(?:invitation to tender|ITT)\b/i.test(type)) add('construction', 1, `notice type “${type}”`);
  else if (/\b(?:invitation to quote|request for quot\w*|ITQ|RFQ)\b/i.test(type)) add('goods', 1, `notice type “${type}”`);
  if (input.issuer && /\b(?:technology|information|digital)\b/i.test(input.issuer)) add('it', 1, `issuer “${input.issuer}”`);
  const docCues = new Map<WorkType, number>();
  for (const name of input.documentNames ?? []) {
    const n = name.replace(/_+/g, ' ');
    const t: WorkType | null = /\b(?:drawings?|IFT|IFC|issued for tender|schedule of quantities|SOQ|planholder)\b/i.test(n) ? 'construction'
      : /\b(?:functional requirements|technology assessment|software)\b/i.test(n) ? 'it' : null;
    if (!t || (docCues.get(t) ?? 0) >= 2) continue;
    docCues.set(t, (docCues.get(t) ?? 0) + 1); add(t, 1, `document “${name.slice(0, 80)}”`);
  }
  const ranked = [...WORK_TYPES].filter(t => t !== 'other').sort((a, b) => scores[b] - scores[a] || WORK_TYPES.indexOf(a) - WORK_TYPES.indexOf(b));
  const [first, second] = [ranked[0]!, ranked[1]!], top = scores[first], lead = top - scores[second];
  if (!top) return { version: WORK_TYPE_VERSION, workType: 'other', confidence: 'low', reasons: ['No work-type cue in the notice title, description, commodities or documents.'], scores };
  const confidence: WorkTypeConfidence = top >= 6 && lead >= 3 ? 'high' : top >= 3 && lead > 0 ? 'medium' : 'low';
  const reasons = signals.filter(s => s.type === first).sort((a, b) => b.weight - a.weight).map(s => `${s.text} (+${s.weight})`);
  if (scores[second]) reasons.push(`Runner-up ${second.replace(/_/g, ' ')} (${scores[second]}): ${signals.filter(s => s.type === second).sort((a, b) => b.weight - a.weight).map(s => s.text).join('; ')}`);
  return { version: WORK_TYPE_VERSION, workType: first, confidence, reasons, scores };
}

const strings = (v: unknown): string[] => Array.isArray(v) ? v.flatMap(strings) : typeof v === 'string' && v.trim() ? [v.trim()] : typeof v === 'number' && Number.isFinite(v) ? [String(v)] : [];
const first = (data: Record<string, unknown>, keys: string[]) => { for (const k of keys) { const s = strings(data[k])[0]; if (s) return s; } return null; };
/** `WorkTypeInput` from a saved record (`records.title`, `records.data`) and its document names. */
export function workTypeInput(record: { title?: string | null; data?: Record<string, unknown> | null }, documentNames: readonly string[] = []): WorkTypeInput {
  const data = (record.data ?? {}) as Record<string, any>;
  const classifications = Array.isArray(data.commodityClassifications) ? data.commodityClassifications.filter((c: any) => c && typeof c === 'object') : [];
  const mainLabel = first(data, ['mainCommodity']);
  const mainCode = classifications.find((c: any) => mainLabel && (c.sourceLabel === mainLabel || c.title === mainLabel))?.code ?? null;
  const codes = [...strings(classifications.map((c: any) => c.code)), ...strings(data.classificationCodes), ...strings(data.unspsc), ...strings(data.unspscCodes)].map(c => c.replace(/\D/g, '')).filter(c => c.length === 8);
  return {
    title: String(record.title || data.title || '') || null,
    description: first(data, ['descriptionText', 'description', 'summary', 'opportunityDescription', 'scope']),
    noticeType: first(data, ['type', 'noticeType', 'opportunityType', 'opportunityTypeGroup', 'procurementType', 'procurementMethod']),
    issuer: first(data, ['issuedBy', 'buyer', 'buyerName', 'organization', 'organisation', 'issuingOrganization']),
    categories: [...strings(data.commodities), ...strings(data.categories), ...strings(data.category), ...strings(classifications.map((c: any) => c.title)), ...(mainLabel ? [mainLabel] : [])],
    codes, mainCode: typeof mainCode === 'string' ? mainCode : null,
    procurementCategories: strings(data.procurementCategory).flatMap(s => s.split(/[,;\s]+/)).filter(Boolean),
    documentNames,
  };
}

/** Field groups an extraction of this kind of work most often needs (a hint; every field stays in scope). */
export const WORK_TYPE_FIELD_GROUPS: Record<WorkType, readonly FieldGroup[]> = {
  construction: ['schedule', 'security', 'insurance', 'commercial', 'eligibility', 'term', 'evaluation', 'scope'],
  maintenance: ['term', 'insurance', 'eligibility', 'commercial', 'schedule', 'security', 'evaluation', 'scope'],
  consulting: ['evaluation', 'eligibility', 'insurance', 'term', 'commercial', 'schedule', 'scope'],
  professional_services: ['evaluation', 'eligibility', 'insurance', 'term', 'commercial', 'schedule', 'scope'],
  goods: ['schedule', 'commercial', 'scope', 'term', 'evaluation', 'parties'],
  services: ['term', 'insurance', 'commercial', 'evaluation', 'eligibility', 'schedule', 'scope'],
  it: ['evaluation', 'term', 'insurance', 'commercial', 'eligibility', 'schedule', 'scope'],
  other: ['schedule', 'commercial', 'eligibility', 'evaluation', 'term', 'insurance', 'security', 'scope', 'parties'],
};
export interface ExtractionHint { workType: WorkType; confidence: WorkTypeConfidence; fieldGroups: FieldGroup[]; classifier: typeof WORK_TYPE_VERSION; note: string }
/**
 * Per-chunk hint for the extract payload (never the system prompt), or null when the classification is
 * low confidence. It only prioritises: the model still extracts every requirement and field it reads.
 */
export function extractionHint(result: WorkTypeResult): ExtractionHint | null {
  if (result.confidence === 'low') return null;
  return { workType: result.workType, confidence: result.confidence, fieldGroups: [...WORK_TYPE_FIELD_GROUPS[result.workType]], classifier: result.version, note: 'Deterministic pre-classification from the saved notice. Use it to prioritise; still extract every requirement and field this passage states, whatever the work type.' };
}

// ---- Requirement keyword sieve ---------------------------------------------------------------------
export const SIEVE_VERSION = 'requirement-sieve-v1';
/**
 * Topics that mark a passage of a drawing set or specification as worth a model call. Percentages count
 * only in a commercial context ("10% of the contract price", "5% bid security"): bare percentages such as
 * "95% compaction" occur on nearly every specification page and say nothing about eligibility or price.
 */
export const SIEVE_TOPICS: ReadonlyArray<readonly [topic: string, pattern: RegExp]> = [
  ['insurance', /\binsur(?:ance|ed|er|ers)\b|\bcommercial general liability\b|\bCGL\b|\badditional(?:ly)? insured\b/i],
  ['bond or security', /\b(?:bid|performance|labou?r and material(?: payment)?|payment|maintenance|tender) (?:bond|security|deposit)s?\b|\bsurety\b|\bconsent of surety\b|\bletter of credit\b|\bbid deposit\b/i],
  ['holdback', /\bhold ?backs?\b|\bretainage\b/i],
  ['closing or deadline', /\bclosing (?:date|time|location)\b|\bdeadline\b|\bsubmission (?:date|deadline|time)\b|\bno later than\b|\bdue (?:date|by)\b/i],
  ['mandatory', /\bmandatory\b|\bdisqualif\w*|\b(?:will|shall) be rejected\b|\bnon-?compliant\b/i],
  ['site meeting', /\bsite (?:meeting|visit|tour)s?\b|\bpre-?(?:bid|tender|proposal|construction) (?:meeting|conference|site visit)\b|\binformation (?:meeting|session)\b/i],
  ['evaluation or weight', /\bevaluation (?:criteria|committee|process|team)\b|\bweighting\b|\bweighted\b|\b(?:rated|scored) (?:criteria|requirements)\b|\bscoring\b|\bpoints? (?:available|awarded)\b/i],
  ['warranty', /\bwarrant(?:y|ies)\b|\bguarantee period\b|\bdeficienc(?:y|ies) (?:period|holdback)\b/i],
  ['liquidated damages', /\bliquidated damages\b|\bpenalt(?:y|ies)\b/i],
  ['WorkSafeBC or COR', /\bwork ?safe ?bc\b|\bWCB\b|\bCOR\b|\bcertificate of recognition\b|\bprime contractor\b/i],
  ['licence or certification', /\blicen[cs](?:e|ed|es|ing)\b|\bcertificat(?:e|ion)s?\b|\bP\.? ?Eng\b|\bregistered professional\b|\bqualified professional\b|\baccredit\w*/i],
  // Not "project reference": that is a drawing title-block label.
  ['experience or references', /\bexperience\b|\bsimilar (?:projects?|work|contracts?)\b|\b(?:client|customer|professional) references?\b|\bproject references\b|\breferences? (?:from|of|for|check)\b/i],
  ['budget', /\bbudget\w*\b|\bestimated (?:contract )?value\b|\bupset (?:limit|price)\b|\bnot to exceed\b|\bmaximum (?:contract )?(?:value|price|amount)\b/i],
  ['currency amount', /(?:\$|\bC\$|\bCAD\s?)\s?\d[\d,]*(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars|CAD)\b/i],
  ['commercial percentage', /\b\d{1,3}(?:\.\d+)?\s?(?:%|per ?cent)\s+(?:of\s+(?:the\s+)?(?:contract|tender|bid|total|price|value|sum|amount)|holdback|bid security|deposit|security|bond)\b/i],
];
export interface SieveResult { pass: boolean; topics: string[] }
/** Which requirement topics a passage mentions; `pass` when any does. */
export function sieveText(text: string): SieveResult {
  const topics = SIEVE_TOPICS.filter(([, re]) => re.test(text)).map(([topic]) => topic);
  return { pass: topics.length > 0, topics };
}

// ---- Read policy -----------------------------------------------------------------------------------
/** Roles that are always read in full. */
export const FULL_READ_ROLES: readonly DocRole[] = ['notice', 'base', 'addendum', 'qa'];
export const SKIM_ROLES: readonly DocRole[] = ['drawing', 'specs'];
/** A supporting document (form, contract terms, appendix) this large is skimmed too (≈ 20 chunks). */
export const LARGE_DOCUMENT_CODE_POINTS = 240_000;
export interface ReadPolicy { mode: 'full' | 'skim'; reason: string }
/**
 * Whether a source is read in full or through the keyword sieve. Notices, base documents, addenda and
 * Q&A are always read in full; a one-chunk document too (a skim saves nothing). For goods, the
 * specifications are the requirements, so they are read in full when the work type is at least medium.
 */
export function readPolicy(p: { docRole: DocRole | string | null; codePoints: number; chunks: number; workType?: Pick<WorkTypeResult, 'workType' | 'confidence'> | null }): ReadPolicy {
  const role = (p.docRole ?? 'base') as DocRole;
  if (FULL_READ_ROLES.includes(role)) return { mode: 'full', reason: `${role}: always read in full` };
  if (p.chunks <= 1) return { mode: 'full', reason: `${role}: one chunk, read in full` };
  if (role === 'specs' && p.workType?.workType === 'goods' && p.workType.confidence !== 'low') return { mode: 'full', reason: 'specs: goods procurement, the specifications are the requirements' };
  if (SKIM_ROLES.includes(role)) return { mode: 'skim', reason: `${role}: keyword sieve` };
  if (p.codePoints >= LARGE_DOCUMENT_CODE_POINTS) return { mode: 'skim', reason: `${role}: very large document (${p.codePoints} code points), keyword sieve` };
  return { mode: 'full', reason: `${role}: read in full` };
}
