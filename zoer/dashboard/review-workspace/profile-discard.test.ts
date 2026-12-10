import { validateCatalogSelect, runCatalogSelect } from '../../../../zoer/backend/src/catalog-reader';
import { validateProfileDraft } from '../../../../zoer/backend/src/procurement/repository';
import { test, expect, mock, afterAll } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanDraft, discardedDraft, emptyDraft, emptyEvidence, hasOptionalDetails, normalizeDraft, optionalDetails, validateDraft } from './profile-types';

// Discarded drafts and the quick start, through the host's validator, read-only runner and profile draft check.
const dir = mkdtempSync(join(tmpdir(), 'profile-discard-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mock.module('../procurement/display', () => ({
  INVENTORY_SQL: '', sourceName: (id: string) => id,
  sql: async (statement: string, parameters: (string | number)[] = []) => { validateCatalogSelect(statement, parameters); return (await runCatalogSelect(path, statement, parameters, true)).rows; },
}));
const { readProfileSummaries } = await import('./profile-summaries');

const quick = { ...emptyDraft(), serviceLines: ['Bridge inspection '], geography: ['Northern BC'], exclusions: [' '] };
const db = new Database(path);
db.exec(`CREATE TABLE procurement_profiles(id TEXT PRIMARY KEY,name TEXT NOT NULL,draft TEXT NOT NULL,draft_version INTEGER NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE procurement_profile_versions(id TEXT PRIMARY KEY,profile_id TEXT NOT NULL,version INTEGER NOT NULL,data TEXT NOT NULL,published_at TEXT NOT NULL,published_by TEXT NOT NULL);`);
const profile = (id: string, name: string, draft: unknown) => db.query("INSERT INTO procurement_profiles VALUES(?,?,?,1,'2026-12-01')").run(id, name, JSON.stringify(draft));
profile('p-draft', 'Working draft', quick);
profile('p-stray', 'dssdf', discardedDraft(emptyDraft(), '2026-12-10T00:00:00Z'));
profile('p-live', 'Published firm', discardedDraft(quick, '2026-12-10T00:00:00Z'));   // a marker never hides a published profile
db.query("INSERT INTO procurement_profile_versions VALUES('v1','p-live',1,'{}','2026-12-01','me')").run();
db.close();

test('a discarded draft leaves every profile list; a published profile never does', async () => {
  expect((await readProfileSummaries([])).map(p => p.name)).toEqual(['Published firm', 'Working draft']);
});

test('discard and restore only add or drop the marker, and the host accepts both drafts', () => {
  const marked = discardedDraft(quick, '2026-12-10T00:00:00Z');
  expect(marked.discardedAt).toBe('2026-12-10T00:00:00Z');
  expect(() => validateProfileDraft(marked)).not.toThrow();
  const restored = discardedDraft(normalizeDraft(marked), null);
  expect('discardedAt' in restored).toBe(false);
  expect(restored).toEqual(cleanDraft(quick) as any);
});

test('the quick start alone (name, service lines, geography, exclusions) passes both checks for Save and publish', () => {
  const clean = cleanDraft(quick);
  expect(validateDraft('Northern Bridges', clean)).toEqual([]);
  expect(() => validateProfileDraft(clean)).not.toThrow();
  expect(clean.serviceLines).toEqual(['Bridge inspection']);
  expect(clean.exclusions).toEqual([]);
  expect(validateDraft('', clean).map(issue => issue.path)).toEqual(['name']);
});

test('More details names what a draft already has in it', () => {
  expect(hasOptionalDetails(quick)).toBe(false);
  expect(hasOptionalDetails({ ...quick, evidence: [emptyEvidence('insurance')] })).toBe(true);
  expect(hasOptionalDetails({ ...quick, scenario: 'team' })).toBe(true);
  expect(hasOptionalDetails({ ...quick, commercial: { ...quick.commercial, minContractValue: 1000 } })).toBe(true);
  expect(hasOptionalDetails(normalizeDraft({ commercial: { currency: 'CAD' } }))).toBe(false);
  // The live test draft: keyword filters, a response time and a commercial policy, named on the closed summary line.
  expect(optionalDetails({ ...quick, excludedKeywords: ['sdf'], responseHours: 2, commercial: { ...quick.commercial, rateBasis: 'hourly', rateLow: 2 } })).toEqual(['keyword filters', 'response time', 'commercial policy']);
  expect(optionalDetails(quick)).toEqual([]);
});
