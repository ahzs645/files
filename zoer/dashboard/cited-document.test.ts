import { describe, expect, test } from 'bun:test';
import { citedDocumentId } from './procurement/citations';

const names = { 'doc-1': 'Notice of Intent.pdf' };

describe('citedDocumentId', () => {
  test('prefers the evidence version', () => expect(citedDocumentId({ sourceId: 'record', version: { documentId: 'doc-9' } }, names)).toBe('doc-9'));
  test('reads a review chunk source id', () => expect(citedDocumentId({ sourceId: 'doc-1:1:review' }, names)).toBe('doc-1'));
  test('ignores record, coverage and unknown documents', () => {
    expect(citedDocumentId({ sourceId: 'record' }, names)).toBeUndefined();
    expect(citedDocumentId({ sourceId: 'coverage' }, names)).toBeUndefined();
    expect(citedDocumentId({ sourceId: 'gone:2:review' }, names)).toBeUndefined();
  });
});
