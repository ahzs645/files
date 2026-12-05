import { describe, expect, test } from 'bun:test';
import { groupIdenticalFiles } from './procurement/identical-files';

const doc = (id: string, name: string, sha256: string | null, status = 'downloaded') => ({ id, name, sha256, status });

describe('groupIdenticalFiles', () => {
  test('lists identical bytes once and names the other listings', () => {
    const files = groupIdenticalFiles([doc('a', 'Specifications Summary', 'x'), doc('b', 'Instructions', 'y'), doc('c', 'Response Form Package - Specifications Summary', 'x')]);
    expect(files.shown.map(f => f.id)).toEqual(['a', 'b']);
    expect(files.alsoListedAs.get('a')).toEqual(['Response Form Package - Specifications Summary']);
    expect(files.alsoListedAs.get('b')).toEqual([]);
    expect(files.shownFor.get('c')).toBe('a');
    expect(files.shownFor.get('b')).toBe('b');
  });
  test('keeps files without saved bytes, and same-named copies add no alias', () => {
    const files = groupIdenticalFiles([doc('a', 'Addendum 1', 'x'), doc('b', 'Addendum 1', 'x'), doc('c', 'Drawings', null, 'failed'), doc('d', 'Plans', null, 'failed')]);
    expect(files.shown.map(f => f.id)).toEqual(['a', 'c', 'd']);
    expect(files.alsoListedAs.get('a')).toEqual([]);
    expect(files.shownFor.get('b')).toBe('a');
  });
});
