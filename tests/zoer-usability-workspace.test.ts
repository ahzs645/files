// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { fieldMatches } from '../zoer/dashboard/review-workspace/fields-queries';

const def = (key: string, label: string, description = '', aliases: string[] = []) => ({ key, label, description, aliases });

describe('Setup › Fields search', () => {
  it('matches every word in the label, key, aliases or description, ignoring case and separators', () => {
    const closing = def('closing_date', 'Closing date', 'When bids are due.', ['submission_deadline']);
    expect(fieldMatches(closing, '')).toBe(true);
    expect(fieldMatches(closing, 'CLOSING')).toBe(true);
    expect(fieldMatches(closing, 'closing_date')).toBe(true);
    expect(fieldMatches(closing, 'submission deadline')).toBe(true);
    expect(fieldMatches(closing, 'bids due')).toBe(true);
    expect(fieldMatches(closing, 'closing budget')).toBe(false);
  });
});

import { batchProgress } from '../zoer/dashboard/procurement/overview-data';
describe('Operations › Overview run progress', () => {
  it('counts a missing-files queue run as the download card does, never by the slice count the host writes mid-slice', () => {
    const slice = { completed: 1, failed: 0, total: 3234, queueScope: 'open' };
    expect(batchProgress(slice, { fullySaved: 1057, withLinks: 3234 })).toBe('1,057 of 3,234 opportunities complete (every file saved)');
    expect(batchProgress(slice, null)).toBeNull();
    expect(batchProgress({ completed: 12, failed: 2, total: 40 })).toBe('12 of 40 done, 2 failed');
  });
});
