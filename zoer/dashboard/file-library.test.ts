import { validateCatalogSelect, runCatalogSelect } from '../../../zoer/backend/src/catalog-reader';
import { test, expect, afterAll } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILE_TYPES, fileKind, fileTypeSql } from './file-library';
import { fileFilterSql } from './document-processing';

// The Files list's type filter through the host's validator and read-only runner, agreeing with the page's rule.
const dir = mkdtempSync(join(tmpdir(), 'file-library-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const db = new Database(path);
db.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE documents(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,url TEXT NOT NULL,name TEXT NOT NULL,media_type TEXT,sha256 TEXT,content BLOB,text TEXT,status TEXT NOT NULL,error TEXT,updated_at TEXT NOT NULL,byte_length INTEGER NOT NULL DEFAULT 0,UNIQUE(record_id,url));`);
db.query("INSERT INTO records VALUES('opportunity:1','opportunity','Road','{}','h','2026-12-01')").run();
const files: [string, string | null][] = [['Spec.PDF', null], ['Form.docx', null], ['Prices.csv', null], ['download', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['photo', 'image/jpeg'], ['Drawings.zip', null], ['Site.dwg', null], ['Notes', 'text/plain']];
for (const [i, [name, media]] of files.entries()) db.query("INSERT INTO documents(id,record_id,url,name,media_type,status,updated_at) VALUES(?,?,?,?,?,'downloaded','2026-12-01')").run(`d${i}`, 'opportunity:1', `u${i}`, name, media);
db.close();

const SEARCH_CLAUSE = (where: string) => `d.name LIKE ? AND ${where} OR r.title LIKE ? AND ${where} OR d.record_id LIKE ? AND ${where}`;
test('each type selects exactly the files the page rule names, through the bridge', async () => {
  for (const [type] of FILE_TYPES) {
    const where = [fileFilterSql('all'), fileTypeSql(type)].filter(Boolean).join(' AND ');
    const statement = `SELECT d.name FROM documents d JOIN records r ON r.id=d.record_id WHERE ${SEARCH_CLAUSE(where)} ORDER BY coalesce((SELECT max(x.updated_at) FROM documents x WHERE x.record_id=d.record_id),'') DESC,d.record_id,d.updated_at DESC,d.id LIMIT 50 OFFSET ?`;
    const parameters = ['%%', '%%', '%%', 0];
    validateCatalogSelect(statement, parameters);
    const names = ((await runCatalogSelect(path, statement, parameters, true)).rows as any[]).map(row => row.name).sort();
    const expected = files.filter(([name, media]) => type === 'all' || fileKind(name, media) === type).map(([name]) => name).sort();
    expect({ type, names }).toEqual({ type, names: expected });
  }
});
