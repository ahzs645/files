import { describe, expect, it } from 'vitest';
import { FIELD_REGISTRY_SEED, formatTyped, parseDuration, sortKey, validateTyped, valueIdentity, type FieldDefLike } from '../../packages/procurement-core/src/index';

const seed = (key: string) => FIELD_REGISTRY_SEED.find(d => d.key === key)!;
const ok = (def: FieldDefLike, raw: unknown, hint?: unknown) => {
  const r = validateTyped(def, raw, hint);
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe('validateTyped', () => {
  it('never invents a currency: a bare $ stays null', () => {
    expect(ok(seed('budget'), '$250,000 excluding GST').value).toMatchObject({ lower: 250000, upper: 250000, currency: null, taxBasis: 'exclusive' });
    expect(ok(seed('insurance.cgl'), { amount: 5000000, currency: 'cad' }).value).toMatchObject({ lower: 5000000, upper: 5000000, currency: 'CAD', basis: 'unknown' });
    expect(validateTyped(seed('budget'), { lower: 5, upper: 1 })).toMatchObject({ ok: false });
  });

  it('money_range needs both bounds', () => {
    const range: FieldDefLike = { key: 'x', label: 'X', valueType: 'money_range' };
    expect(validateTyped(range, { lower: null, upper: 10 }).ok).toBe(false);
    expect(ok(range, { lower: 5, upper: 10, currency: null }).value).toMatchObject({ lower: 5, upper: 10 });
  });

  it('parses durations without converting days or weeks into months', () => {
    expect(parseDuration('three (3) years with two (2) additional one (1) year extensions')).toMatchObject({ amount: 3, unit: 'year', months: 36, extensions: [{ amount: 1, unit: 'year', months: 12 }, { amount: 1, unit: 'year', months: 12 }] });
    expect(parseDuration('90 days')).toMatchObject({ amount: 90, unit: 'day', months: null, extensions: [] });
    expect(parseDuration('no term stated')).toBeNull();
    expect(ok(seed('term.initial'), { amount: 24, unit: 'months', from: 'award' }).value).toMatchObject({ amount: 24, unit: 'month', months: 24, from: 'award' });
    // Fixture shape: {value, unit, renewals}
    expect(ok(seed('term.initial'), { value: 2, unit: 'year', renewals: [{ value: 1, unit: 'year', count: 2 }] }).value).toMatchObject({ months: 24, extensions: [{ months: 12 }, { months: 12 }] });
    const noUnit = ok(seed('term.initial'), { amount: 3 });
    expect(noUnit.value).toMatchObject({ amount: 3, unit: null, months: null });
    expect(noUnit.warnings.join(' ')).toMatch(/unit not stated/);
  });

  it('keeps the count of explicitly repeated renewal periods in parsing, display and comparison', () => {
    const raw = 'renewed for a further three (3) one year periods';
    const saved = { amount: 1, unit: 'year', months: 12, from: null, extensions: [], raw };
    expect(parseDuration(raw)).toMatchObject({
      amount: null, unit: null, extensions: [1, 1, 1].map(amount => ({ amount, unit: 'year', months: 12 })),
    });
    expect(formatTyped('duration', saved).text).toBe('3 × 1 year extensions');
    expect(valueIdentity('duration', saved)).toBe(valueIdentity('duration', parseDuration(raw)));
    expect(valueIdentity('duration', saved)).not.toBe(valueIdentity('duration', { ...saved, raw: 'one year' }));
    expect(valueIdentity('duration', saved)).not.toBe(valueIdentity('duration', { ...saved, raw: 'renewed for two one-year periods' }));
    expect(formatTyped('duration', { ...saved, raw: 'four further successive one year terms' }).text).toBe('4 × 1 year extensions');
  });

  it('dates keep the raw text and use the Pacific default zone only as a labelled default', () => {
    const v = ok(seed('closing_date'), { raw: '2026-11-27 2:00:00 PM' }).value as any;
    expect(v).toMatchObject({ raw: '2026-11-27 2:00:00 PM', precision: 'instant', date: '2026-11-27', zone: 'America/Vancouver', zoneBasis: 'default' });
    expect(ok(seed('closing_date'), 'November 23, 2026').value).toMatchObject({ precision: 'date', date: '2026-11-23' });
  });

  it('enum options outside the registry are kept as raw text, not forced into an option', () => {
    expect(ok(seed('site_meeting'), { option: 'Mandatory', raw: 'A mandatory site meeting' }).value).toEqual({ option: 'mandatory', raw: 'A mandatory site meeting' });
    const other = ok(seed('site_meeting'), { option: 'virtual', raw: 'virtual info session' });
    expect(other.value).toEqual({ option: null, raw: 'virtual info session' });
    expect(other.warnings).toHaveLength(1);
  });

  it('boolean_conditional: a yes with a stated condition is conditional', () => {
    expect(ok(seed('wsbc_clearance'), true).value).toEqual({ answer: true, condition: null });
    expect(ok(seed('wsbc_clearance'), { value: true, condition: 'before award' }).value).toEqual({ answer: 'conditional', condition: 'before award' });
    expect(ok(seed('wsbc_clearance'), { answer: 'no' }).value).toEqual({ answer: false, condition: null });
    expect(validateTyped(seed('wsbc_clearance'), { answer: 'maybe' }).ok).toBe(false);
  });

  it('accepted alternate types: a bid bond as a percent or as an amount', () => {
    expect(ok(seed('security.bid_bond'), { pct: 10, of: 'tender price' })).toMatchObject({ valueType: 'percent', value: { pct: 10, of: 'tender price' } });
    expect(ok(seed('security.bid_bond'), { lower: 5000, upper: 5000, currency: null }, 'money')).toMatchObject({ valueType: 'money' });
    expect(ok(seed('security.bid_bond'), '10% of the tendered price')).toMatchObject({ valueType: 'percent', value: { pct: 10 } });
    const unaccepted = ok(seed('holdback'), { pct: 10 }, 'contact');
    expect(unaccepted.warnings[0]).toMatch(/not accepted/);
  });

  it('lists, contacts and numbers', () => {
    expect(ok(seed('credentials'), ['Gas fitter licence', { text: 'COR', qualifier: 'partner_can_satisfy' }]).value).toEqual({ items: [{ text: 'Gas fitter licence', qualifier: null }, { text: 'COR', qualifier: 'partner_can_satisfy' }] });
    expect(validateTyped({ key: 'c', label: 'C', valueType: 'contact' }, { name: null, email: 'not-an-email' }).ok).toBe(false);
    expect(ok({ key: 'n', label: 'N', valueType: 'number' }, { value: 70 }).value).toEqual({ n: 70, unit: null });
    expect(validateTyped({ key: 't', label: 'T', valueType: 'text' }, '   ').ok).toBe(false);
  });
});

describe('sortKey and valueIdentity', () => {
  it('keeps business days distinct from calendar days in saved and newly extracted durations', () => {
    const saved = { amount: 3, unit: 'day', months: null, from: null, extensions: [], raw: 'three (3) Business Days' };
    const calendar = { ...saved, raw: 'three (3) calendar days' };
    const mixed = { ...saved, raw: '3 days, with 1 business day for intake' };
    expect(formatTyped('duration', saved).text).toBe('3 business days');
    expect(formatTyped('duration', calendar).text).toBe('3 calendar days');
    expect(formatTyped('duration', mixed).text).toBe('3 days');
    expect(sortKey('duration', saved).unit).toBe('business_day');
    expect(valueIdentity('duration', saved)).not.toBe(valueIdentity('duration', calendar));
    expect(parseDuration('10 working days')).toMatchObject({ amount: 10, unit: 'working_day', months: null });
    expect(ok(seed('term.initial'), saved).value).toMatchObject({ unit: 'business_day' });
  });

  it('projects values to num/text/unit without inventing units', () => {
    expect(sortKey('money', { lower: null, upper: 2000000, currency: null })).toEqual({ num: 2000000, text: null, unit: null });
    expect(sortKey('duration', { amount: 3, unit: 'year', months: 36 })).toEqual({ num: 36, text: null, unit: 'month' });
    expect(sortKey('duration', { amount: 90, unit: 'day', months: null })).toEqual({ num: 90, text: null, unit: 'day' });
    expect(sortKey('percent', { pct: 30, of: null })).toEqual({ num: 30, text: null, unit: '%' });
    expect(sortKey('date', { precision: 'date', date: '2026-11-27', iso: null }).text).toBe('2026-11-27');
    expect(sortKey('text', '  Some   TEXT ')).toEqual({ num: null, text: 'some text', unit: null });
  });

  it('identity ignores source wording', () => {
    const a = ok(seed('closing_date'), { raw: 'November 23, 2026' }).value, b = ok(seed('closing_date'), { raw: '2026-11-23' }).value;
    expect(valueIdentity('date', a)).toBe(valueIdentity('date', b));
    expect(valueIdentity('money', { lower: 1, upper: 1, currency: 'CAD', raw: 'one' })).toBe(valueIdentity('money', { lower: 1, upper: 1, currency: 'CAD', raw: '$1 CAD' }));
    expect(valueIdentity('text', 'Kamloops.')).toBe(valueIdentity('text', 'kamloops'));
  });
});
