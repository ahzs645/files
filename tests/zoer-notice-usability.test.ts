// @vitest-environment jsdom
/**
 * Opened-notice usability pass: requirement group order and search.
 */
import { describe, expect, it } from 'vitest';
import { REQUIREMENT_CATEGORIES } from '../packages/procurement-core/src/contracts';
import { NO_FILTERS, REQUIREMENT_GROUP_ORDER, filterRequirements, requirementGroups, type RequirementRow } from '../zoer/dashboard/review-workspace/notice-queries';

const row = (i: number, patch: Partial<RequirementRow> = {}): RequirementRow => ({ id: `q${i}`, lotId: null, stageRunId: 'x', ordinal: i, text: `Requirement ${i}`, strength: 'preferred', category: 'other', actor: null, requiredBy: null, conditionText: null, grounding: 'exact', supersedes: [], conflicts: [], reviewState: null, reviewValue: null, revision: 0, spanCount: 1, sourceName: null, page: null, heading: null, match: null, matchRevision: 0, ...patch });

describe('requirement groups', () => {
  it('puts deal-breakers first whatever the mandatory counts', () => {
    // Submission has the most mandatory items, as on large RFPs; eligibility and credentials still lead.
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => row(i, { category: 'submission', strength: 'mandatory' })),
      row(40, { category: 'technical' }), row(41, { category: 'other' }), row(42, { category: 'legal' }), row(43, { category: 'personnel' }),
      row(44, { category: 'insurance', strength: 'mandatory' }), row(45, { category: 'commercial' }), row(46, { category: 'schedule' }),
      row(47, { category: 'experience' }), row(48, { category: 'credential' }), row(49, { category: 'eligibility' }), row(50, { category: 'equipment' }),
      row(51, { category: 'eligibility', strength: 'mandatory' }),
    ];
    expect(requirementGroups(rows).map(group => group.category)).toEqual(['eligibility', 'credential', 'insurance', 'experience', 'schedule', 'commercial', 'technical', 'submission', 'legal', 'personnel', 'equipment', 'other']);
    const eligibility = requirementGroups(rows)[0];
    expect(eligibility.rows.map(item => item.id)).toEqual(['q49', 'q51']);
    expect(eligibility.mandatory).toBe(1);
  });
  it('orders every category the core extractor can emit, with unknown ones before other', () => {
    expect([...REQUIREMENT_CATEGORIES].filter(category => category !== 'other').every(category => (REQUIREMENT_GROUP_ORDER as readonly string[]).includes(category))).toBe(true);
    expect(requirementGroups([row(1, { category: 'other' }), row(2, { category: 'safety' }), row(3, { category: '' }), row(4, { category: 'legal' })]).map(group => group.category)).toEqual(['legal', 'safety', 'other']);
  });
});

describe('requirement search', () => {
  const rows = [
    row(1, { text: 'Proponents must carry Commercial General Liability insurance of $5,000,000.' }),
    row(2, { text: 'Provide a WorkSafeBC clearance letter.', actor: 'Proponent' }),
    row(3, { text: 'Submit three references.', conditionText: 'If the proponent is a joint venture', heading: 'Section 4.2 Experience' }),
    row(4, { text: 'Original wording', reviewState: 'corrected', reviewValue: { text: 'Corrected: insurance certificate before award' } }),
    row(5, { text: 'Café access must remain open', strength: 'mandatory' }),
  ];
  const ids = (text: string, patch = {}) => filterRequirements(rows, { ...NO_FILTERS, ...patch, text }).map(item => item.id);
  it('matches every word, case- and accent-insensitive, in the text and its context lines', () => {
    expect(ids('insurance')).toEqual(['q1', 'q4']);
    expect(ids('worksafebc clearance')).toEqual(['q2']);
    expect(ids('joint venture')).toEqual(['q3']);
    expect(ids('section 4.2')).toEqual(['q3']);
    expect(ids('cafe')).toEqual(['q5']);
    expect(ids('insurance clearance')).toEqual([]);
    expect(ids('  ')).toHaveLength(5);
  });
  it('combines with the other filters', () => {
    expect(ids('access', { strength: 'mandatory' })).toEqual(['q5']);
    expect(ids('insurance', { strength: 'mandatory' })).toEqual([]);
  });
});
