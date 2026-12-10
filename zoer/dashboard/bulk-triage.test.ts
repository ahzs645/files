import { test, expect, mock } from 'bun:test';

// Bulk Shortlist and Add to pursuits: one bounded loop of the single-row saves, with an honest result line.
const records = new Map<string, any>([
  ['opportunity:a', { id: 'opportunity:a', kind: 'opportunity', sourceKey: 'a', sourceId: 'bc-bid', starred: 0 }],
  ['opportunity:b', { id: 'opportunity:b', kind: 'opportunity', sourceKey: 'b', sourceId: 'canadabuys', starred: 1 }],
  ['opportunity:c', { id: 'opportunity:c', kind: 'opportunity', sourceKey: 'c', sourceId: 'bc-bid', starred: 0 }],
  ['award:x', { id: 'award:x', kind: 'award', importKey: 'x', sourceId: 'bc-bid', starred: 0 }],
]);
const read = async (_statement: string, ids: (string | number)[]) => ids.map(id => records.get(String(id))).filter(Boolean);
mock.module('./procurement/display', () => ({ sql: read }));
mock.module('./backend', () => ({ setStar: async () => { throw Error('not injected'); } }));
mock.module('./procurement/state-client', () => ({ readProcurementState: async () => ({ pursuits: [], searches: [] }), saveProcurementState: async () => { throw Error('not injected'); } }));
const { BULK_TRIAGE_MAX, addToPursuits, bulkResultText, shortlistNotices } = await import('./procurement/bulk-triage');

test('Shortlist stars only the notices not shortlisted yet, by their source key, and reports the rest', async () => {
  const starred: string[] = [];
  const result = await shortlistNotices(['opportunity:a', 'opportunity:b', 'award:x', 'opportunity:gone'], true, { read, star: async (kind, key) => { starred.push(`${kind}:${key}`); } });
  expect(starred.sort()).toEqual(['award:x', 'opportunity:a']);
  expect(result).toEqual({ changed: 2, skipped: 1 });
  expect(bulkResultText(result, 'Shortlisted', 'already shortlisted')).toBe('Shortlisted 2 notices (1 already shortlisted).');
});

test('a failed save stops the loop and says how many were saved first', async () => {
  let calls = 0;
  const result = await shortlistNotices(['opportunity:a', 'opportunity:c'], true, { read, star: async () => { if (++calls > 1) throw Error('Star is still saving.'); } });
  expect(result.changed).toBe(1); expect(result.failed).toBe('Star is still saving.');
  expect(bulkResultText(result, 'Shortlisted', 'already shortlisted')).toBe('Shortlisted 1 notice, then stopped: Star is still saving.');
  expect(bulkResultText({ changed: 0, skipped: 2 }, 'Shortlisted', 'already shortlisted')).toBe('Nothing to change: all 2 notices already shortlisted.');
});

test('Add to pursuits adds opportunities not tracked yet at Watching, with their source; awards and tracked ones are left', async () => {
  const saved: any[] = [];
  const result = await addToPursuits(['opportunity:a', 'opportunity:b', 'award:x'], {
    read, state: async () => ({ pursuits: [{ recordId: 'opportunity:a' } as any], searches: [] }),
    save: async input => { saved.push(input); return { pursuits: [], searches: [] }; },
  });
  expect(saved).toEqual([{ operation: 'pursuit.upsert', recordId: 'opportunity:b', sourceId: 'canadabuys', stage: 'Watching', notes: '', expectedVersion: 0 }]);
  expect(result).toEqual({ changed: 1, skipped: 2 });
});

test('more than the bulk limit is refused before anything is saved', async () => {
  const ids = Array.from({ length: BULK_TRIAGE_MAX + 1 }, (_, i) => `opportunity:${i}`);
  await expect(shortlistNotices(ids, true, { read, star: async () => {} })).rejects.toThrow(`at most ${BULK_TRIAGE_MAX}`);
});
