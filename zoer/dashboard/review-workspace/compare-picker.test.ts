import { validateCatalogSelect, runCatalogSelect } from '../../../../zoer/backend/src/catalog-reader';
import { test, expect, afterAll } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPARE_PICKER_LIMIT, comparePickerSql } from './compare-picker';

// Compare's picker through the host's validator and read-only runner.
const dir = mkdtempSync(join(tmpdir(), 'compare-picker-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const db = new Database(path);
db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);');
const record = (id: string, title: string, buyer: string, status: string, closingDate: string, updated: string, kind = 'opportunity') =>
  db.query('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, kind, title, JSON.stringify({ status, closingDate, description: title, issuedBy: buyer }), 'h', updated);
record('closed-new', 'Road paving 2025', 'City of Delta', 'Closed', '2025-01-10', '2026-12-09T00:00:00Z');
record('open-late', 'Road paving 2027', 'City of Delta', 'Open', '2027-03-31', '2026-01-01T00:00:00Z');
record('open-soon', 'Bridge repair', 'Ministry of Transportation', 'Open', '2026-12-20', '2026-01-02T00:00:00Z');
record('open-undated', 'Road survey', 'City of Delta', 'Open', '', '2026-01-03T00:00:00Z');
record('closed-old', 'Road 100% line painting', 'Town of Smithers', 'Closed', '2024-02-01', '2025-06-01T00:00:00Z');
record('award-1', 'Road paving award', 'City of Delta', 'Awarded', '2025-01-10', '2026-12-09T00:00:00Z', 'award');
db.close();

const ids = async (search: string) => {
  const q = comparePickerSql(search, Date.parse('2026-12-10T18:00:00Z'));
  validateCatalogSelect(q.sql, q.parameters);
  return ((await runCatalogSelect(path, q.sql, q.parameters, true)).rows as any[]).map(row => row.id);
};

test('open opportunities first, soonest closing first; closed after, newest first; awards never', async () => {
  expect(await ids('')).toEqual(['open-soon', 'open-late', 'open-undated', 'closed-new', 'closed-old']);
  expect(COMPARE_PICKER_LIMIT).toBeLessThanOrEqual(20);
});

test('every word must match the title, the buyer or the id; wildcards are literal', async () => {
  expect(await ids('road delta')).toEqual(['open-late', 'open-undated', 'closed-new']);
  expect(await ids('transportation')).toEqual(['open-soon']);
  expect(await ids('closed-old')).toEqual(['closed-old']);
  expect(await ids('100%')).toEqual(['closed-old']);
  expect(await ids('r_ad')).toEqual([]);
});
