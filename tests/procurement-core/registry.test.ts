import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FACT_FIELD_KEYS, FIELD_REGISTRY_SEED, VALUE_TYPES, classifySourceDocument, comparePortal, normalizeFieldKey, parseDeadline, renderRegistryPrompt,
  resolveFieldKey, sourceRank, validateExtractionOutput, type ExtractRegistryEntry,
} from '../../packages/procurement-core/src/index';

const registry: ExtractRegistryEntry[] = FIELD_REGISTRY_SEED.map(d => ({ ...d, status: 'canonical' }));
const fixture = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/bcbid-fields-2026-12-05.json'), 'utf8')) as { fields: Array<{ opportunityId: string; key: string; label: string | null; type: string; value: any; raw: string }> };

/** Converts one field of the 2026-12-05 extraction experiment into an extract v2 model fact. */
function toModelFact(f: (typeof fixture.fields)[number]) {
  const v = f.value;
  const [valueType, value] = ((): [string, unknown] => {
    switch (f.type) {
      case 'datetime': case 'date': return ['date', { raw: String(v) }];
      case 'duration': return ['duration', { amount: v.value, unit: v.unit, from: v.from ?? null, extensions: v.renewals ?? [] }];
      case 'money': return ['money', { amount: v.amount, currency: v.currency ?? null, basis: v.basis }];
      case 'percent': return ['percent', { pct: v.value, of: v.of ?? null }];
      case 'boolean': return ['boolean_conditional', { answer: v, condition: null }];
      case 'boolean_conditional': return ['boolean_conditional', { answer: v.value, condition: v.condition ?? null }];
      case 'enum': return ['enum', { option: v.value, raw: String(v.value) }];
      case 'list': return ['list', { items: v.map((i: any) => typeof i === 'string' ? i : { text: String(i.text ?? i.description ?? i.item ?? i.name ?? JSON.stringify(i)), qualifier: null }) }];
      case 'location': return ['text', [v.name, v.address, v.city, v.region, ...(v.sites ?? [])].filter(Boolean).join(', ')];
      case 'contact': return ['contact', v];
      case 'quantity': return ['number', { n: v.value, unit: v.unit }];
      case 'integer': return ['number', { n: v }];
      default: return ['text', typeof v === 'string' ? v : JSON.stringify(v)];
    }
  })();
  const known = resolveFieldKey(registry, f.key);
  const qualifier = f.type === 'money' && typeof v?.basis === 'string' ? v.basis : null;
  return known ? { fieldKey: f.key, valueType, value, qualifier, status: 'stated', quote: f.raw || f.key } : { fieldKey: 'new', proposedKey: f.key, label: f.label, valueType, value, qualifier, status: 'stated', quote: f.raw || f.key };
}

describe('FIELD_REGISTRY_SEED', () => {
  it('keeps every v1 fact key 1:1 and has unique keys and aliases', () => {
    const keys = FIELD_REGISTRY_SEED.map(d => d.key);
    for (const key of FACT_FIELD_KEYS) expect(keys).toContain(key);
    expect(new Set(keys).size).toBe(keys.length);
    const aliases = FIELD_REGISTRY_SEED.flatMap(d => d.aliases.map(a => normalizeFieldKey(a)));
    expect(new Set(aliases).size).toBe(aliases.length);
    for (const alias of aliases) expect(keys).not.toContain(alias);
    for (const d of FIELD_REGISTRY_SEED) {
      expect(normalizeFieldKey(d.key)).toBe(d.key);
      expect(VALUE_TYPES).toContain(d.valueType);
      if (d.valueType === 'enum') expect(d.config.options?.length).toBeGreaterThan(1);
    }
  });

  it('renders a stable prompt block without the legacy catch-all or discovered fields', () => {
    const block = renderRegistryPrompt([...registry, { key: 'warranty.period', label: 'Warranty', valueType: 'duration', status: 'discovered' }]);
    expect(block.split('\n')).toHaveLength(FIELD_REGISTRY_SEED.length - 1);
    expect(block).toContain('- security.bid_bond (percent|money|boolean_conditional) — Bid security (bond/deposit)');
    expect(block).toContain('options: mandatory, optional, none.');
    expect(block).not.toContain('warranty.period');
    expect(block).not.toMatch(/^- other /m);
  });
});

describe('key resolution', () => {
  it('normalises keys and follows aliases and merges', () => {
    expect(normalizeFieldKey(' Insurance.CGL Per-Occurrence ')).toBe('insurance.cgl_per_occurrence');
    expect(normalizeFieldKey('9lives')).toBeNull();
    expect(resolveFieldKey(registry, 'closing_datetime')).toEqual({ key: 'closing_date', status: 'canonical', via: 'alias' });
    expect(resolveFieldKey(registry, 'insurance.cgl.per_occurrence')?.key).toBe('insurance.cgl');
    const merged = [...registry, { key: 'warranty', status: 'merged' as const, mergedInto: 'warranty.period' }, { key: 'warranty.period', status: 'discovered' as const }];
    expect(resolveFieldKey(merged, 'warranty')).toEqual({ key: 'warranty.period', status: 'discovered', via: 'key' });
    const cycle = [{ key: 'a', status: 'merged' as const, mergedInto: 'b' }, { key: 'b', status: 'merged' as const, mergedInto: 'a' }];
    expect(resolveFieldKey(cycle, 'a')?.key).toBeDefined();
  });
});

describe('extract v2 validation against the 2026-12-05 tender extractions', () => {
  const facts = fixture.fields.map(toModelFact);
  const result = validateExtractionOutput({ requirements: [], facts, coverage: { complete: true, note: null } }, { registry });

  it('keeps every field: none is dropped and none collapses into other', () => {
    const errors = result.issues.filter(i => i.severity === 'error');
    expect(errors).toEqual([]);
    expect(result.facts).toHaveLength(fixture.fields.length);
    expect(result.facts.filter(f => f.fieldKey === 'other')).toEqual([]);
  });

  it('maps known aliases onto canonical fields and keeps proposals as discovered keys', () => {
    const byOriginal = new Map(fixture.fields.map((f, i) => [`${f.opportunityId}:${f.key}`, result.facts[i]!]));
    expect(byOriginal.get('236016:closing_datetime')).toMatchObject({ fieldKey: 'closing_date', valueType: 'date', semanticType: 'date' });
    expect(byOriginal.get('236190:holdback.percent')).toMatchObject({ fieldKey: 'holdback', valueType: 'percent', value: { pct: 10 } });
    const cgl = [...byOriginal.entries()].find(([k]) => k.endsWith(':insurance.cgl.per_occurrence'))![1];
    expect(cgl).toMatchObject({ fieldKey: 'insurance.cgl', qualifier: 'per_occurrence', valueType: 'money' });
    expect(byOriginal.get('236016:bid_validity_period')).toMatchObject({ fieldKey: 'bid_validity_period', proposedKey: 'bid_validity_period', label: 'Quotation irrevocability', valueType: 'duration', value: { amount: 20, unit: 'day', months: null } });
    // A percent bid security never becomes a money:bid_security amount.
    const bidSecurity = [...byOriginal.entries()].find(([k]) => k.endsWith(':bid_security'))![1];
    expect(bidSecurity).toMatchObject({ fieldKey: 'bid_security' });
  });

  it('drops a new field without a value type, and keeps an unknown non-"new" key as a proposal', () => {
    const r = validateExtractionOutput({ facts: [
      { fieldKey: 'new', proposedKey: 'warranty.period', label: 'Warranty', value: '1 year', quote: 'q' },
      { fieldKey: 'Liquidated Damages', valueType: 'text', value: '$500/day', quote: 'q' },
      { fieldKey: 'new', label: 'No key', valueType: 'text', value: 'x', quote: 'q' },
      { fieldKey: 'budget', semanticType: 'money:insurance_limit', value: { lower: 1, upper: 1 }, quote: 'q' },
      { fieldKey: 'new', proposedKey: 'cgl', label: 'CGL', valueType: 'money', value: { amount: 2000000, currency: null }, quote: 'q' },
    ], requirements: [] }, { registry });
    expect(r.facts.map(f => [f.fieldKey, f.proposedKey ?? null])).toEqual([['liquidated_damages', 'liquidated_damages'], ['insurance.cgl', 'cgl']]);
    expect(r.issues.filter(i => i.severity === 'error').map(i => i.message)).toEqual([
      'New field warranty.period needs a valueType (money|money_range|duration|date|enum|boolean_conditional|percent|list|text|contact|number).',
      'A new field needs a proposedKey (lower-case dotted snake case).',
      'fieldKey budget cannot carry semanticType money:insurance_limit.',
    ]);
  });
});

describe('source ranking', () => {
  it('derives addendum ordinals from real file names', () => {
    expect(classifySourceDocument('Addendum #3 - Q&A')).toEqual({ docRole: 'addendum', addendumNo: 3, issuedAt: null });
    expect(classifySourceDocument('1239-202 Addendum No.4 - 1239-202-Addendum No.4-2026 11 25-.pdf')).toEqual({ docRole: 'addendum', addendumNo: 4, issuedAt: '2026-11-25' });
    expect(classifySourceDocument('Addendum 4 - RFP 2026-23PM Concession Services Addendum #004.pdf').addendumNo).toBe(4);
    expect(classifySourceDocument('Amendment # 5 - CNV Website Replacement RFP').addendumNo).toBe(5);
    expect(classifySourceDocument('Q&A No.1')).toEqual({ docRole: 'qa', addendumNo: 1, issuedAt: null });
    expect(classifySourceDocument('1239-202 Issued for Tender Drawings - 1239-202-SR6.pdf').docRole).toBe('drawing');
    expect(classifySourceDocument('Website Replacement RFP - Website_Redesign_RFP_October_2026.pdf').docRole).toBe('base');
    expect(classifySourceDocument('anything', 'notice').docRole).toBe('notice');
    expect([sourceRank({ docRole: 'notice', addendumNo: null }), sourceRank({ docRole: 'base', addendumNo: null }), sourceRank({ docRole: 'addendum', addendumNo: null }), sourceRank({ docRole: 'addendum', addendumNo: 3 })]).toEqual([0, 1, 2, 4]);
  });
});

describe('comparePortal', () => {
  const closing = FIELD_REGISTRY_SEED.find(d => d.key === 'closing_date')!.portalBinding!;
  it('compares closing dates in America/Vancouver', () => {
    expect(comparePortal(closing, '2026-11-27', 'date', parseDeadline('November 23, 2026'), 'resolved')).toBe('differs');
    expect(comparePortal(closing, '2026-11-27', 'date', parseDeadline('2026-11-27 2:00:00 PM'), 'resolved')).toBe('match');
    // 2026-11-28T05:00Z is still Nov 27 in Vancouver.
    expect(comparePortal(closing, '2026-11-27', 'date', parseDeadline('2026-11-28T05:00:00Z'), 'resolved')).toBe('match');
    expect(comparePortal(closing, '2026-11-27 2:00:00 PM', 'date', parseDeadline('2026-11-27 3:00:00 PM'), 'superseded_resolved')).toBe('differs');
    expect(comparePortal(closing, null, 'date', parseDeadline('2026-11-27'), 'resolved')).toBe('portal_missing');
    expect(comparePortal(closing, '2026-11-27', null, null, 'not_found')).toBe('docs_missing');
    expect(comparePortal(closing, '2026-11-27', null, null, 'conflicting')).toBe('not_comparable');
  });
  it('compares buyer names loosely', () => {
    expect(comparePortal({ fields: ['issuedBy'], compare: 'text_norm' }, 'City of Pitt Meadows', 'text', 'The City of Pitt Meadows', 'resolved')).toBe('match');
    expect(comparePortal({ fields: ['issuedBy'], compare: 'text_norm' }, 'City of Pitt Meadows', 'text', 'District of Hope', 'resolved')).toBe('differs');
    // An acronym for the full name is the same buyer; two letters ("BC") prove nothing.
    expect(comparePortal({ fields: ['issuedBy'], compare: 'text_norm' }, 'Provincial Health Services Authority (Incl. BCCSS)', 'text', 'PHSA', 'resolved')).toBe('match');
    expect(comparePortal({ fields: ['issuedBy'], compare: 'text_norm' }, 'British Columbia', 'text', 'BC', 'resolved')).toBe('differs');
  });
});
