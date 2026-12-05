/** Where a cited quote sits in a document's extracted text, so a PDF can open at that page. */

/** Index of the quote in the text; quotes can differ in trailing whitespace or punctuation, so fall back to their opening words. */
export function quoteIndex(text: string, quote: string): { index: number; length: number } | null {
  const needle = quote.trim();
  if (!needle) return null;
  for (const part of [needle, needle.slice(0, 40)]) {
    const index = text.indexOf(part);
    if (index >= 0) return { index, length: part.length };
  }
  return null;
}

/**
 * The 1-based PDF page holding the quote. Zoer's extractor writes `[Page N]` before each page;
 * text from other extractors may separate pages with form feeds instead. Null when the quote
 * is not in the text or the text carries no page breaks.
 */
export function citedPage(text: string, quote: string): number | null {
  const found = quoteIndex(text, quote);
  if (!found) return null;
  const before = text.slice(0, found.index);
  const markers = [...before.matchAll(/^\[Page (\d+)\]$/gm)];
  if (markers.length) return Number(markers[markers.length - 1]![1]);
  if (/^\[Page \d+\]$/m.test(text)) return 1;
  if (text.includes('\f')) return before.split('\f').length;
  return null;
}
