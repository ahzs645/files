import { validateCatalogSelect, runCatalogSelect } from '../../../zoer/backend/src/catalog-reader';
import { test, expect, afterAll, mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Setup › Import & export: every statement through the host's validator and read-only runner.
const dir = mkdtempSync(join(tmpdir(), 'settings-export-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const read = async (statement: string, parameters: (string | number)[] = []) => { validateCatalogSelect(statement, parameters); return (await runCatalogSelect(path, statement, parameters, true)).rows as any[]; };
mock.module('./procurement/display', () => ({ sql: read, sourceName: (id: string) => id }));
mock.module('./procurement/state-client', () => ({ readProcurementState: async () => ({ pursuits: [], searches: [] }) }));
const ex = await import('./settings-export');

const db = new Database(path);
db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);');
const record = (id: string, kind: string, data: Record<string, unknown>) => db.query('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, kind, String(data.description ?? id), JSON.stringify(data), 'h', '2026-12-01T00:00:00Z');
for (let i = 0; i < 1203; i++) record(`opportunity:${String(i).padStart(5, '0')}`, 'opportunity', { processId: `P${i}`, description: `Road ${i}`, issuedBy: 'City', status: 'Open', closingDate: '2027-01-05', detailUrl: `https://bcbid/${i}`, starred: i % 100 === 0 });
record('canadabuys:cb-1', 'opportunity', { sourceId: 'canadabuys', referenceNumber: 'PW-1', title: 'Federal bridge', issuingOrganization: 'PSPC', closingDate: '2027-02-01T14:00:00-05:00', sourceUrl: 'https://canadabuys/1' });
// An empty sourceId is BC Bid's, like a missing one.
record('opportunity:empty', 'opportunity', { sourceId: '', processId: 'PE', description: 'Empty source' });
// Far past the others, so the counts read two rowid ranges.
db.query('INSERT INTO records(rowid,id,kind,title,data,hash,updated_at) VALUES(9000,?,?,?,?,?,?)').run('canadabuys:cb-2', 'opportunity', 'Far row', JSON.stringify({ sourceId: 'canadabuys', title: 'Far row', starred: true }), 'h', '2026-12-01T00:00:00Z');
record('award:1', 'award', { opportunityId: 'A1', opportunityDescription: 'Paving award', issuingOrganization: 'City', awardDate: '2026-06-01', starred: true });
db.close();

test('counts per source and kind', async () => {
  const rows = await ex.readSourceCounts('opportunity', read);
  expect(rows.map(row => [row.sourceId, row.total, row.shortlisted])).toEqual([['bc-bid', 1204, 13], ['canadabuys', 2, 1]]);
});

test('every source is read in keyset pages, with the same columns for every source', async () => {
  const rows = await ex.readAllSources('opportunity', false, read);
  expect(rows).toHaveLength(1206);
  expect(new Set(rows.map(row => row.id)).size).toBe(1206);
  expect(rows.find(row => row.sourceId === 'canadabuys')).toMatchObject({ reference: 'PW-1', title: 'Federal bridge', buyer: 'PSPC', link: 'https://canadabuys/1', shortlisted: '' });
  expect(rows.find(row => row.id === 'opportunity:00000')).toMatchObject({ sourceId: 'bc-bid', reference: 'P0', title: 'Road 0', date: '2027-01-05', shortlisted: 'yes' });
  expect(await ex.readAllSources('opportunity', true, read)).toHaveLength(14);
  const awards = await ex.readAllSources('award', false, read);
  expect(awards).toEqual([expect.objectContaining({ reference: 'A1', title: 'Paving award', date: '2026-06-01', shortlisted: 'yes' })]);
});

test('the manifest says what the file is and is not', () => {
  const manifest = ex.allSourcesManifest('opportunity', 1204, 1204, false, '2026-12-10T00:00:00Z');
  expect(manifest.truncated).toBe(false);
  expect(manifest.notes!.join(' ')).toContain('Import accepts BC Bid JSON only');
  expect(ex.allSourcesManifest('award', 3, 4, true).truncated).toBe(true);
});
