import { describe, expect, it, test } from 'vitest';
import { FIELD_REGISTRY_SEED, optionText, parseDeadline, renderFact, renderValue } from '../../packages/procurement-core/src/index';

const seed = (key: string) => FIELD_REGISTRY_SEED.find(d => d.key === key)!;

describe('renderValue', () => {
  it('says when a currency is not stated', () => {
    expect(renderValue(seed('budget'), { lower: null, upper: 250000, currency: null, basis: 'total_contract', taxBasis: 'exclusive', raw: 'up to $250,000' }, 'resolved')).toEqual({
      text: 'Up to $250,000', detail: 'currency not stated; total contract; tax exclusive', raw: 'up to $250,000', tone: 'neutral', sort: { num: 250000, text: null, unit: null },
    });
    expect(renderValue('money', { lower: 1000, upper: 2000, currency: 'CAD', basis: 'unknown', taxBasis: 'unknown', raw: null }, 'resolved').text).toBe('$1,000 CAD – $2,000 CAD');
  });

  it('shows instants in their zone and date-only values with their missing time', () => {
    expect(renderValue(seed('closing_date'), parseDeadline('2026-11-27 2:00:00 PM'), 'resolved')).toMatchObject({ text: '2026-11-27 14:00', detail: 'America/Vancouver (zone assumed)' });
    expect(renderValue(seed('closing_date'), parseDeadline('November 23, 2026'), 'superseded_resolved')).toMatchObject({ text: '2026-11-23', detail: 'time not stated; superseded an earlier statement', tone: 'info' });
  });

  it('never shows a candidate for a conflicting field and keeps absence wording distinct', () => {
    expect(renderValue(seed('budget'), { lower: 1, upper: 1, currency: null }, 'conflicting')).toMatchObject({ text: 'Conflicting values', tone: 'warning', sort: { num: null } });
    expect(renderValue(seed('budget'), null, 'explicitly_absent').text).toBe('Not provided (stated)');
    expect(renderValue(seed('budget'), null, 'not_found').text).toBe('Not found');
  });

  it('formats the other value types', () => {
    expect(renderValue(seed('term.initial'), { amount: 3, unit: 'year', months: 36, from: 'award', extensions: [{ amount: 1, unit: 'year', months: 12 }, { amount: 1, unit: 'year', months: 12 }], raw: null }, 'resolved')).toMatchObject({ text: '3 years + 2 × 1 year extensions', detail: 'from award' });
    expect(renderValue(seed('wsbc_clearance'), { answer: 'conditional', condition: 'before award' }, 'resolved')).toMatchObject({ text: 'Conditional', detail: 'before award' });
    expect(renderValue(seed('holdback'), { pct: 10, of: 'work done' }, 'resolved')).toMatchObject({ text: '10%', detail: 'of work done' });
    expect(renderValue(seed('site_meeting'), { option: null, raw: 'virtual info session' }, 'resolved')).toMatchObject({ text: 'virtual info session', detail: 'not one of the registered options' });
    expect(renderValue(seed('credentials'), { items: [{ text: 'COR', qualifier: 'partner_can_satisfy' }, { text: 'Gas licence', qualifier: null }] }, 'resolved')).toMatchObject({ text: '2 items', detail: 'COR (partner_can_satisfy); Gas licence' });
    expect(renderValue('number', { n: 70, unit: null }, 'resolved')).toMatchObject({ text: '70', detail: 'unit not stated' });
  });

  it('reads a stored unparsed date again from its text', () => {
    expect(renderValue('date', { raw: 'November 12 , 2026', precision: 'unknown' }, 'resolved')).toMatchObject({ text: '2026-11-12', detail: 'time not stated' });
    expect(renderValue('date', { raw: 'TBD', precision: 'unknown' }, 'resolved')).toMatchObject({ text: 'TBD', detail: 'not a recognised date' });
  });

  it('shows an intentionally month-level award window without inventing a day', () => {
    expect(renderValue('date', { raw: 'December 2026/ January 2027', precision: 'unknown' }, 'resolved')).toMatchObject({
      text: 'December 2026/ January 2027', detail: null, sort: { num: null },
    });
  });

  it('says a single list item or a nameless contact once', () => {
    expect(renderValue(seed('credentials'), { items: [{ text: 'CNV Business Licence', qualifier: null }] }, 'resolved')).toMatchObject({ text: 'CNV Business Licence', detail: null });
    expect(renderValue(seed('credentials'), { items: [{ text: 'Business licence', qualifier: 'where required' }] }, 'resolved')).toMatchObject({ text: 'Business licence', detail: 'where required' });
    expect(renderValue('contact', { email: 'buyer@example.org' }, 'resolved')).toMatchObject({ text: 'buyer@example.org', detail: null });
    expect(renderValue('contact', { name: 'Pat Lee', email: 'pat@example.org' }, 'resolved')).toMatchObject({ text: 'Pat Lee', detail: 'pat@example.org' });
  });

  it('renders v1 facts from their semantic type', () => {
    expect(renderFact({ semanticType: 'money:insurance_limit', status: 'stated', value: { lower: 5000000, upper: 5000000, currency: 'CAD', basis: 'unknown', taxBasis: 'unknown', raw: null } }).text).toBe('$5,000,000 CAD');
    expect(renderFact({ semanticType: 'date', status: 'stated', value: { raw: 'Nov 30', precision: 'unknown' } }).text).toBe('Nov 30');
  });
});

test('spelled-out option keys keep their abbreviations', () => {
  expect(optionText('bc_bid_electronic')).toBe('BC Bid electronic');
  expect(optionText('gst_exclusive')).toBe('GST exclusive');
  expect(optionText('wsbc_clearance')).toBe('WSBC clearance');
  expect(optionText('if_it_applies')).toBe('If it applies');
});
