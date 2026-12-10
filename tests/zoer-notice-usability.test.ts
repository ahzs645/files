// @vitest-environment jsdom
/**
 * Opened-notice usability pass: requirement group order and search, the Decision tab's key terms, and what recording
 * a decision may do to the notice's pursuit.
 */
import { describe, expect, it } from 'vitest';
import { REQUIREMENT_CATEGORIES } from '../packages/procurement-core/src/contracts';
import { NO_FILTERS, REQUIREMENT_GROUP_ORDER, filterRequirements, requirementGroups, type RequirementRow } from '../zoer/dashboard/review-workspace/notice-queries';
import { toNoticeFieldValue } from '../zoer/dashboard/review-workspace/fields-queries';
import { keyFacts } from '../zoer/dashboard/review-workspace/key-facts';
import { pursuitChange, pursuitDoneText, pursuitOffer } from '../zoer/dashboard/review-workspace/decision-pursuit';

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

describe('key terms on the Decision tab', () => {
  const value = (fieldKey: string, label: string, patch: Record<string, unknown> = {}) => toNoticeFieldValue({
    fieldKey, label, lotId: '', state: 'resolved', value: JSON.stringify({ raw: `${label} value` }), valueType: 'text', defType: 'text', groupKey: null, defStatus: 'canonical',
    winningFactId: `f-${fieldKey}`, contributingFactIds: '[]', supersededFactIds: '[]', variants: '[]', quote: `${label} quote`, page: 3, documentId: 'd1', sourceName: 'RFP.pdf', sourceKind: 'document', ...patch,
  });
  it('lists stated facts in reading order, with their evidence, and drops not-found ones', () => {
    const facts = keyFacts([
      value('credentials', 'Credentials and licences'),
      value('questions_deadline', 'Questions deadline', { state: 'not_found', value: null }),
      value('submission.method', 'Submission method', { sourceKind: 'notice', documentId: null }),
      value('evaluation.price_weight', 'Price weight'),
      value('evaluation.weights', 'Evaluation weights', { state: 'explicitly_absent', value: null }),
      value('term.initial', 'Initial term'),
      value('budget', 'Buyer budget'),
      value('governing_law', 'Governing law'),
    ]);
    expect(facts.map(fact => fact.label)).toEqual(['How to submit', 'Evaluation', 'Initial term', 'Mandatory credentials']);
    expect(facts[0]).toMatchObject({ fromListing: true, documentId: null, factId: 'f-submission.method' });
    // Price weight stands in for the evaluation weights the documents don't state.
    expect(facts[1]).toMatchObject({ fieldLabel: 'Price weight', documentId: 'd1', quote: 'Price weight quote', page: 3 });
    expect(facts.every(fact => !/not found|not provided/i.test(fact.text))).toBe(true);
  });
  it('flags disagreeing sources and counts lots', () => {
    const facts = keyFacts([
      value('questions_deadline', 'Questions deadline', { state: 'conflicting' }),
      value('term.initial', 'Initial term', { lotId: '2' }), value('term.initial', 'Initial term', { lotId: '1' }),
    ]);
    expect(facts[0]).toMatchObject({ label: 'Questions deadline', conflicting: true });
    expect(facts[1]).toMatchObject({ label: 'Initial term', lots: 2 });
    const list = toNoticeFieldValue({ fieldKey: 'credentials', label: 'Credentials and licences', lotId: '', state: 'resolved', value: JSON.stringify({ items: [{ text: 'Business licence', qualifier: null }, { text: 'WorkSafeBC clearance', qualifier: null }] }), valueType: 'list', defType: 'list', defStatus: 'canonical', contributingFactIds: '[]', supersededFactIds: '[]', variants: '[]' });
    expect(keyFacts([list])[0].text).toBe('Business licence; WorkSafeBC clearance');
    expect(keyFacts(null)).toEqual([]);
    expect(keyFacts([])).toEqual([]);
  });
  it('reads a deadline as Evidence does, not as the stored text', () => {
    const deadline = value('questions_deadline', 'Questions deadline', { valueType: 'date', defType: 'date',
      value: JSON.stringify({ raw: 'December 28, 2026 2:00 PM', precision: 'instant', iso: '2026-12-28T21:00:00.000Z', zone: 'America/Vancouver', zoneBasis: 'default' }) });
    expect(keyFacts([deadline])[0].text).toBe('Dec 28, 2026 · 2:00 PM');
    const day = value('questions_deadline', 'Questions deadline', { valueType: 'date', defType: 'date', value: JSON.stringify({ raw: 'December 28, 2026', precision: 'date', date: '2026-12-28' }) });
    expect(keyFacts([day])[0].text).toBe('Dec 28, 2026');
  });
});

describe('decision and pursuit', () => {
  const at = (stage: 'Watching' | 'Reviewing' | 'Preparing' | 'Submitted' | 'Closed', notes = 'Team: Ana') => ({ stage, version: 4, notes });
  it('offers to add a pursued notice to Pursuits at Reviewing, or move it on from Watching', () => {
    expect(pursuitOffer('pursue', null)).toEqual({ kind: 'add', stage: 'Reviewing' });
    expect(pursuitOffer('pursue', at('Watching'))).toEqual({ kind: 'advance', from: 'Watching', stage: 'Reviewing' });
    expect(pursuitOffer('pursue', at('Preparing'))).toBeNull();
    expect(pursuitChange(pursuitOffer('pursue', null), true, 'close', null)).toEqual({ stage: 'Reviewing', notes: '', expectedVersion: 0 });
    expect(pursuitChange(pursuitOffer('pursue', null), false, 'close', null)).toBeNull();
    expect(pursuitChange(pursuitOffer('pursue', at('Watching')), true, 'close', at('Watching'))).toEqual({ stage: 'Reviewing', notes: 'Team: Ana', expectedVersion: 4 });
  });
  it('offers to close or move an active pursuit on No bid, and leaves finished ones alone', () => {
    expect(pursuitOffer('no_bid', at('Preparing'))).toEqual({ kind: 'stop', from: 'Preparing' });
    expect(pursuitOffer('no_bid', null)).toBeNull();
    expect(pursuitOffer('no_bid', at('Submitted'))).toBeNull();
    expect(pursuitOffer('monitor', at('Preparing'))).toBeNull();
    const offer = pursuitOffer('no_bid', at('Preparing'));
    expect(pursuitChange(offer, true, 'close', at('Preparing'))).toEqual({ stage: 'Closed', notes: 'Closed reason: no-bid\nTeam: Ana', expectedVersion: 4 });
    expect(pursuitChange(offer, true, 'watch', at('Preparing'))).toEqual({ stage: 'Watching', notes: 'Team: Ana', expectedVersion: 4 });
    expect(pursuitChange(offer, true, 'keep', at('Preparing'))).toBeNull();
    expect(pursuitChange(pursuitOffer('no_bid', at('Watching')), true, 'watch', at('Watching'))).toBeNull();
  });
  it('says what happened', () => {
    expect(pursuitDoneText({ stage: 'Reviewing' }, { kind: 'add', stage: 'Reviewing' })).toBe('Decision recorded and added to Pursuits (Reviewing). Nothing was submitted.');
    expect(pursuitDoneText({ stage: 'Closed' }, { kind: 'stop', from: 'Preparing' })).toMatch(/closed as No bid/);
  });
});

describe('notice keys', async () => {
  const { noticeKeyAction } = await import('../zoer/dashboard/procurement/notice-keys');
  const press = (key: string, patch: Partial<KeyboardEvent> = {}, target: unknown = document.body) => ({ key, metaKey: false, ctrlKey: false, altKey: false, defaultPrevented: false, target, ...patch }) as KeyboardEvent;
  it('steps with j and k, and leaves the expanded view with Escape', () => {
    expect(noticeKeyAction(press('j'), false)).toBe('next');
    expect(noticeKeyAction(press('k'), false)).toBe('previous');
    expect(noticeKeyAction(press('Escape'), true)).toBe('collapse');
    expect(noticeKeyAction(press('Escape'), false)).toBeNull();
    expect(noticeKeyAction(press('J'), false)).toBeNull();
  });
  it('leaves text fields, modified keys and handled events alone', () => {
    const input = document.createElement('input'), area = document.createElement('textarea'), combo = document.createElement('div');
    combo.setAttribute('role', 'combobox');
    const inside = document.createElement('span'); combo.append(inside);
    for (const target of [input, area, inside]) expect(noticeKeyAction(press('j', {}, target), false)).toBeNull();
    expect(noticeKeyAction(press('j', { ctrlKey: true }), false)).toBeNull();
    expect(noticeKeyAction(press('k', { metaKey: true }), false)).toBeNull();
    expect(noticeKeyAction(press('j', { defaultPrevented: true }), false)).toBeNull();
    expect(noticeKeyAction(press('Escape', {}, input), true)).toBeNull();
  });
});
