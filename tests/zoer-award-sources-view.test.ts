import { describe, expect, it } from 'vitest';
import { awardRows, awardSummary, liveAwardRun, type AwardInput } from '../zoer/dashboard/procurement/award-sources';
import { awardCollectionKey } from '../zoer/dashboard/procurement/source-adapters';
import { liveRunFor } from '../zoer/dashboard/procurement/source-schedules';

const now = Date.parse('2026-12-25T18:00:00Z');
const entry = (id: string, value: unknown) => ({ key: awardCollectionKey(id), value });
const done = (id: string) => entry(id, { status: 'complete', lastSuccessAt: '2026-12-24T18:00:00Z', error: null, units: { a: { status: 'complete', lastSuccessAt: '2026-12-24T18:00:00Z' } } });
const view = (input: Partial<AwardInput>) => { const full = { entries: [], now, ...input } as AwardInput, rows = awardRows(full); return { rows, ...awardSummary(rows, full) }; };
const run = (sourceId: string, status = 'running', actionId = 'awards.collect') => ({ runId: 'r', actionId, status, createdAt: '2026-12-25T17:59:00Z', input: { sourceId } });

describe('award collection status', () => {
  it('never collected is not a problem, and unread or unreadable state is never shown as "Never"', () => {
    expect(view({})).toMatchObject({ status: { tone: 'idle', text: 'Not collected yet' }, last: { text: 'Never' } });
    expect(view({}).rows.every(row => !row.problem)).toBe(true);
    expect(view({ entries: undefined })).toMatchObject({ status: { text: 'Loading…' }, last: { text: 'Loading…' } });
    expect(view({ entries: undefined, entriesError: true })).toMatchObject({ status: { text: 'Unknown' }, last: { text: 'Unknown' } });
    expect(view({ entries: [entry('canadabuys', 'nonsense')] }).rows[0]).toMatchObject({ problem: true, statusText: 'Saved state not readable' });
  });

  it('a file this Zoer cannot read makes the source need attention and says what to do, although the run succeeded', () => {
    const result = view({ entries: [entry('canadabuys', { status: 'incomplete', lastSuccessAt: '2026-12-01T18:00:00Z',
      error: { code: 'source_too_large', message: '1 of 1 fiscal year(s) incomplete or failed: Read contract history; award notices larger than one 20 MiB response (20.7 MiB), and this Zoer cannot read files in parts; update Zoer. Saved awards are kept.' },
      units: { '2026-2027': { status: 'incomplete', retrievedAt: '2026-12-25T17:00:00Z', lastSuccessAt: '2026-12-01T18:00:00Z' } } }), done('bidsandtenders'), done('municipal-sites')] });
    expect(result.status).toEqual({ tone: 'warn', text: 'Needs attention · CanadaBuys' });
    // The part-read attempt does not count as collected.
    expect(result.rows[0]).toMatchObject({ problem: true, lastAt: '2026-12-01T18:00:00Z', lastRun: '0 of 1 fiscal year complete', message: expect.stringContaining('Update Zoer') });
  });

  it('counts failed portals in the source’s own noun and speaks of awards', () => {
    const [, row] = view({ entries: [entry('bidsandtenders', { status: 'incomplete', error: { code: 'source_http_error', message: 'HTTP 503' }, units: { a: { status: 'failed' }, b: { status: 'complete', lastSuccessAt: '2026-12-20T00:00:00Z' } } })] }).rows;
    expect(row).toMatchObject({ statusText: 'Needs attention · 1 portal failed', lastRun: '1 of 2 portals complete', message: expect.stringContaining('Awards saved earlier are kept') });
  });

  it('a step that ran out of time or a stale lease continues by itself; all collected reads Collected', () => {
    expect(view({ entries: [entry('canadabuys', { status: 'incomplete', error: { code: 'time_budget' } })] })).toMatchObject({ status: { tone: 'warn', text: 'Part-way · the next run continues' }, rows: [{ problem: false }, {}, {}] });
    expect(view({ entries: [entry('canadabuys', { status: 'running', leaseUntil: '2026-12-25T17:00:00Z' })] }).status.text).toBe('Interrupted; the next run continues');
    expect(view({ entries: [done('canadabuys'), done('bidsandtenders'), done('municipal-sites')] })).toMatchObject({ status: { tone: 'good', text: 'Collected' }, last: { note: null } });
    expect(view({ entries: [done('canadabuys')] }).last.note).toBe('1 of 3 sources');
  });

  it('award runs and opportunity runs of one source do not stand in for each other', () => {
    expect(liveAwardRun([run('canadabuys')], 'canadabuys')).toBeDefined();
    expect(liveAwardRun([run('canadabuys')], 'bidsandtenders')).toBeUndefined();
    expect(liveAwardRun([run('all')], 'bidsandtenders')).toBeDefined();
    expect(liveAwardRun([run('canadabuys', 'succeeded'), run('canadabuys', 'running', 'procurement.collect')])).toBeUndefined();
    expect(liveRunFor([run('canadabuys')], 'canadabuys')).toBeUndefined();
    expect(liveRunFor([run('canadabuys', 'running', 'procurement.collect')], 'canadabuys')).toBeDefined();
  });
});
