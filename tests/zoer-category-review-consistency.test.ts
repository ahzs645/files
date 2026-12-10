import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validateCatalogSelect } from '../../zoer/backend/src/catalog-reader';
import { buyerValue, formatField, latestReview } from '../zoer/dashboard/procurement/ai';
import { buildProcurementQuery } from '../zoer/dashboard/procurement/catalog';
import { namesBuyerOrPlace, readLabelFacets, readRecordLabels } from '../zoer/dashboard/procurement/label-reader';
import { composePrompt } from '../zoer/dashboard/review-fields';

const { host } = vi.hoisted(() => ({ host: vi.fn() }));
vi.mock('../zoer/dashboard/bridge', () => ({ host }));

let db: DatabaseSync;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE records(id TEXT PRIMARY KEY, kind TEXT, data TEXT, updated_at TEXT); CREATE TABLE reviews(id TEXT PRIMARY KEY, record_id TEXT, prompt_id TEXT, status TEXT, result TEXT, created_at TEXT)');
  host.mockReset();
  host.mockImplementation(async (method: string, input: { statement: string; parameters: (string | number)[] }) => {
    expect(method).toBe('catalog.query');
    validateCatalogSelect(input.statement, input.parameters);
    const rows = db.prepare(`SELECT * FROM (${input.statement}) LIMIT 201`).all(...input.parameters);
    return { rows: rows.slice(0, 200), truncated: rows.length > 200 };
  });
});
afterEach(() => db.close());

function record(id: string, data: Record<string, unknown> = {}) {
  db.prepare('INSERT INTO records VALUES (?, ?, ?, ?)').run(id, 'opportunity', JSON.stringify(data), '');
}
function review(id: string, recordId: string, labels: string[], extra: { created_at?: string; prompt_id?: string | null; status?: string; purpose?: unknown } = {}) {
  const row = { id, record_id: recordId, prompt_id: 'categories', status: 'succeeded', created_at: '2026-09-01T00:00:00Z', ...extra, result: { labels, ...('purpose' in extra ? { purpose: extra.purpose } : {}) } };
  db.prepare('INSERT INTO reviews VALUES (?, ?, ?, ?, ?, ?)').run(row.id, row.record_id, row.prompt_id, row.status, JSON.stringify(row.result), row.created_at);
  return row;
}
function filtered(label: string) {
  const query = buildProcurementQuery({ aiLabel: label });
  validateCatalogSelect(query.statement, query.parameters);
  validateCatalogSelect(query.countStatement, query.countParameters);
  const ids = db.prepare(query.statement).all(...query.parameters).map(row => row.id);
  expect(db.prepare(query.countStatement).get(...query.countParameters)?.total).toBe(ids.length);
  return ids;
}

describe('current AI categories use the same review in rows, filters and facets', () => {
  it('drops removed labels, ignores evidence and failed attempts, and breaks time ties by ID', async () => {
    record('notice');
    const history = [
      review('winner-b', 'notice', ['Roofing', 'Roofing']),
      // Later insertion is not a newer review; tied timestamps use the larger ID.
      review('winner-a', 'notice', ['Construction']),
      review('old', 'notice', ['Old category'], { created_at: '2026-08-01T00:00:00Z' }),
      review('failed', 'notice', ['Failed category'], { status: 'failed', created_at: '2026-10-01T00:00:00Z' }),
      review('evidence', 'notice', ['Evidence category'], { prompt_id: 'evidence:requirements', created_at: '2026-10-02T00:00:00Z' }),
      review('procurement', 'notice', ['Procurement category'], { prompt_id: 'procurement:question', created_at: '2026-10-03T00:00:00Z' }),
      review('purpose', 'notice', ['Purpose category'], { purpose: 'requirements', created_at: '2026-10-04T00:00:00Z' }),
    ];
    expect(latestReview(history)?.id).toBe('winner-b');
    expect(filtered('Roofing')).toEqual(['notice']);
    for (const label of ['Construction', 'Old category', 'Failed category', 'Evidence category', 'Procurement category', 'Purpose category']) expect(filtered(label)).toEqual([]);
    expect(await readRecordLabels(['notice'])).toEqual(new Map([['notice', ['Roofing', 'Roofing']]]));
    expect(await readLabelFacets()).toEqual({ reviewed: 1, counts: [['Roofing', 1]], placeLike: [] });
  });

  it('matches JavaScript purpose truthiness and handles legacy missing prompt IDs', async () => {
    const purposes = [undefined, null, false, 0, '', true, 1, 'requirements', [], {}];
    const expected = new Map<string, string[]>();
    for (const [index, purpose] of purposes.entries()) {
      const id = String(index).padStart(2, '0');
      record(id);
      const history = [review(`${id}-old`, id, ['Previous']), review(`${id}-new`, id, ['Current'], { created_at: '2026-10-01T00:00:00Z', prompt_id: null, purpose })];
      expected.set(id, latestReview(history).result.labels);
    }
    expect(await readRecordLabels([...expected.keys()])).toEqual(expected);
    expect(filtered('Current')).toEqual([...expected].filter(([, labels]) => labels[0] === 'Current').map(([id]) => id));
    expect(await readLabelFacets()).toEqual({ reviewed: 10, counts: [['Current', 5], ['Previous', 5]], placeLike: [] });
  });

  it.each(['100% coverage', 'under_score', 'Buyer "quoted" work', 'Path \\ roof', "Owner's work", 'Équipement'])('matches an ordinarily encoded label literally: %s', async label => {
    record('match'); record('other');
    review('match-review', 'match', [label]);
    review('other-review', 'other', ['1000 coverage', 'underXscore', 'A different label']);
    expect(filtered(label)).toEqual(['match']);
    expect((await readRecordLabels(['match'])).get('match')).toEqual([label]);
  });

  it('selects winners before the host cap and pages both row labels and facets', async () => {
    const ids = Array.from({ length: 205 }, (_, i) => String(i).padStart(3, '0'));
    for (const id of ids) { record(id); review(`${id}-winner`, id, ['Roofing']); }
    for (let i = 0; i < 220; i++) review(`history-${i}`, '000', ['Removed'], { created_at: '2026-08-01T00:00:00Z' });
    const labels = await readRecordLabels([...ids, '000']);
    expect(labels.size).toBe(205);
    expect([...labels.values()].every(value => value[0] === 'Roofing')).toBe(true);
    expect(await readLabelFacets()).toEqual({ reviewed: 205, counts: [['Roofing', 205]], placeLike: [] });
  });
});

describe('AI tag spellings and buyer or place tags', () => {
  it('counts spellings that differ in case, spaces or hyphens as one tag, and the filter matches all of them', async () => {
    record('a'); record('b'); record('c'); record('d');
    review('a-review', 'a', ['Closing date passed', 'closing date passed']);
    review('b-review', 'b', ['closing-date-passed']);
    review('c-review', 'c', ['Closing date passed', 'Roofing']);
    review('d-review', 'd', ['closingXdate passed', 'closing date passed soon']);
    const facets = await readLabelFacets();
    // "a" carries two spellings but counts once; the most used spelling names the tag. "closingXdate" is another tag.
    expect(facets.counts).toEqual([['Closing date passed', 3], ['closing date passed soon', 1], ['closingXdate passed', 1], ['Roofing', 1]]);
    for (const spelling of ['Closing date passed', 'closing-date-passed', 'CLOSING_DATE_PASSED', ' closing  date passed ', 'Closing Date Passed']) expect(filtered(spelling)).toEqual(['a', 'b', 'c']);
  });

  it('lists tags that mostly name the notice\'s own buyer or place apart from work types', async () => {
    record('hydro', { issuedBy: 'BC Hydro', region: 'Lower Mainland' });
    record('hydro2', { issuedBy: 'BC Hydro and Power Authority' });
    record('nanaimo', { issuedBy: 'City of Nanaimo', place: { municipality: 'Nanaimo' } });
    record('dnd', { issuingOrganization: 'Department of National Defence (DND)' });
    review('r1', 'hydro', ['BC Hydro', 'wood pole replacement', 'Construction']);
    review('r2', 'hydro2', ['bc-hydro', 'construction']);
    review('r3', 'nanaimo', ['Nanaimo, BC', 'roofing']);
    review('r4', 'dnd', ['DND', 'Psychometric assessment']);
    expect((await readLabelFacets()).placeLike).toEqual(['BC Hydro', 'DND', 'Nanaimo, BC']);
  });

  it('tells a buyer or place name from a work word inside a buyer name', () => {
    expect(namesBuyerOrPlace('british-columbia', ['', 'British Columbia', ''])).toBe(true);
    expect(namesBuyerOrPlace('Saanich BC', ['District of Saanich', '', 'Saanich'])).toBe(true);
    expect(namesBuyerOrPlace('construction', ['Ministry of Transportation and Infrastructure Construction Branch'])).toBe(false);
    expect(namesBuyerOrPlace('Roofing', [null, undefined, ''])).toBe(false);
    // "British Columbia" reads as BC, so the live BC Hydro tag sits with buyers and places, not work types.
    expect(namesBuyerOrPlace('BC Hydro', ['British Columbia Hydro and Power Authority'])).toBe(true);
    expect(namesBuyerOrPlace('BC Transit', ['BC Transit'])).toBe(true);
  });
});

describe('legacy disclosed amounts retain unknown currency', () => {
  it.each([undefined, null, '', '$', 'usd', 'CAD dollars', 42])('never assumes CAD for currency %s', currency => {
    const funding = { status: 'disclosed', amount: 80_000, currency, basis: 'Stated budget' };
    const value = buyerValue({ result: { fields: { funding } } });
    expect(value.label).toBe('Buyer budget (AI-extracted)');
    expect(value.text).toBe('80,000 · currency unknown');
    expect(formatField('funding', funding)).toBe('80,000 · currency unknown · Stated budget');
  });

  it('keeps known currency and separate insurance and bond roles', () => {
    const instructions = composePrompt('Assess.', [
      { key: 'insurance', label: 'Insurance', type: 'money', description: 'Required coverage.', role: 'insurance_limit' },
      { key: 'bond', label: 'Bond', type: 'money', description: 'Required bond.', role: 'bid_security' },
    ]);
    const fields = { funding: { status: 'disclosed', amount: 80_000 }, insurance: { amount: 5_000_000, currency: 'CAD' }, bond: { amount: 10_000, currency: 'CAD' } };
    const value = buyerValue({ result: { fields, prompt: { instructions } } });
    expect(value.text).toBe('80,000 · currency unknown');
    expect(value.others.map(other => other.label)).toEqual(['Insurance limit (AI-extracted)', 'Bond or bid security (AI-extracted)']);
    expect(formatField('funding', { ...fields.funding, currency: 'USD' })).not.toContain('currency unknown');
    expect(formatField('funding', { status: 'disclosed', currency: 'CAD' })).toBe('Amount not stated');
  });
});
