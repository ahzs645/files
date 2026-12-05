import { describe, expect, test } from 'bun:test';
import { citedPage, quoteIndex } from './procurement/cited-page';

const text = '[Page 1]\nInstructions to proponents\n[Page 2]\nScope of work\n[Page 3]\nThe Contractor shall maintain CGL of not less than $5,000,000 per occurrence.\n[Page 4]\nPricing';

describe('citedPage', () => {
  test('returns the page marker before the quote', () => {
    expect(citedPage(text, 'CGL of not less than $5,000,000 per occurrence')).toBe(3);
    expect(citedPage(text, 'Scope of work')).toBe(2);
  });
  test('falls back to the opening words when the quote ends differently', () => {
    expect(citedPage(text, 'The Contractor shall maintain CGL of not less than $5,000,000 per occurrence, naming the District')).toBe(3);
  });
  test('uses form feeds when the text has no page markers', () => {
    expect(citedPage('one\ftwo\fthree holdback', 'three holdback')).toBe(3);
  });
  test('is null when the quote is missing or the text has no pages', () => {
    expect(citedPage(text, 'liquidated damages')).toBeNull();
    expect(citedPage('plain text with a quote', 'a quote')).toBeNull();
    expect(citedPage(text, '  ')).toBeNull();
  });
  test('does not treat inline mentions as page markers', () => {
    expect(citedPage('[Page 1]\nsee [Page 9] of the drawings\nbond 10%', 'bond 10%')).toBe(1);
  });
});

describe('quoteIndex', () => {
  test('finds the exact quote first', () => {
    expect(quoteIndex('abc def', 'def')).toEqual({ index: 4, length: 3 });
  });
});
