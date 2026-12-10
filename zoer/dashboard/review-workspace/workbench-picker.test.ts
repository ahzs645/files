import { validateCatalogSelect, runCatalogSelect } from '../../../../zoer/backend/src/catalog-reader';
import { test, expect, afterAll } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PICKER_LIMIT, workbenchPickerSql } from './workbench-picker';

// The AI pipeline test picker through the host's validator and read-only runner.
const dir = mkdtempSync(join(tmpdir(), 'workbench-picker-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const db = new Database(path);
db.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE documents(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,url TEXT NOT NULL,name TEXT NOT NULL,media_type TEXT,sha256 TEXT,content BLOB,text TEXT,status TEXT NOT NULL,error TEXT,updated_at TEXT NOT NULL,byte_length INTEGER NOT NULL DEFAULT 0,UNIQUE(record_id,url));`);
const record = (id: string, status: string, closingDate: string, updated: string) => db.query('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'opportunity', `Road ${id}`, JSON.stringify({ status, closingDate, description: `Road ${id}` }), 'h', updated);
record('closed-recent', 'Closed', '2025-01-10', '2026-12-09T00:00:00Z');   // most recently updated, but closed
record('open-files-soon', 'Open', '2027-01-05', '2026-01-01T00:00:00Z');
record('open-files-late', 'Open', '2027-03-31', '2026-01-02T00:00:00Z');
record('open-nofiles', 'Open', '2027-06-01', '2026-12-08T00:00:00Z');
record('closed-files', 'Closed', '2025-02-01', '2026-06-01T00:00:00Z');
const doc = (id: string, recordId: string, status = 'downloaded') => db.query("INSERT INTO documents(id,record_id,url,name,status,updated_at) VALUES(?,?,?,?,?,'2026-01-01')").run(id, recordId, `u-${id}`, id, status);
doc('a', 'open-files-soon'); doc('b', 'open-files-late'); doc('c', 'closed-files'); doc('d', 'open-nofiles', 'failed');
db.close();

const read = async (search: string) => {
  const q = workbenchPickerSql(search, Date.parse('2026-12-10T18:00:00Z'));
  validateCatalogSelect(q.sql, q.parameters);
  return (await runCatalogSelect(path, q.sql, q.parameters, true)).rows as any[];
};

test('open notices with saved files come first, newest closing first; closed ones last', async () => {
  expect((await read('')).map(row => row.id)).toEqual(['open-files-late', 'open-files-soon', 'open-nofiles', 'closed-files', 'closed-recent']);
  expect(workbenchPickerSql('').sql).toContain(`LIMIT ${PICKER_LIMIT}`);
});

test('search matches the title or the id, with LIKE wildcards taken literally', async () => {
  expect((await read('files-s')).map(row => row.id)).toEqual(['open-files-soon']);
  expect(await read('100%')).toEqual([]);
});
