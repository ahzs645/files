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
