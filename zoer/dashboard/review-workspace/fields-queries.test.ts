import { validateCatalogSelect, runCatalogSelect } from '../../../../zoer/backend/src/catalog-reader';
import { test, expect, mock, afterAll } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Field registry reads (schema v3) and the registry-driven Evidence grid, run through the host's validator and its
// real read-only runner against the CONTRACT §2 v3 tables in a temp catalog.
const dir = mkdtempSync(join(tmpdir(), 'review-fields-')), path = join(dir, 'catalog.sqlite');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const statements: string[] = [];
const read = async (statement: string, parameters: (string | number)[] = []) => { validateCatalogSelect(statement, parameters); statements.push(statement); return (await runCatalogSelect(path, statement, parameters, true)).rows as any[]; };
const core = await import('../../../packages/procurement-core/src/index.ts');
mock.module('@bcbid/procurement-core', () => core);
mock.module('../procurement/display', () => ({ INVENTORY_SQL: '', sourceName: (id: string) => id, sql: read }));
const fq = await import('./fields-queries');
const ev = await import('./evidence-queries');

const db = new Database(path);
db.exec(`CREATE TABLE records(id TEXT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,data TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);
CREATE TABLE documents(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,url TEXT NOT NULL,name TEXT NOT NULL,media_type TEXT,sha256 TEXT,content BLOB,text TEXT,status TEXT NOT NULL,error TEXT,updated_at TEXT NOT NULL,byte_length INTEGER NOT NULL DEFAULT 0,UNIQUE(record_id,url));
CREATE TABLE procurement_extractions(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,document_id TEXT,source_kind TEXT NOT NULL,sha256 TEXT NOT NULL,name TEXT NOT NULL,extractor_version TEXT NOT NULL,text TEXT NOT NULL,text_sha256 TEXT NOT NULL,code_points INTEGER NOT NULL,status TEXT NOT NULL,blocks TEXT NOT NULL DEFAULT '[]',limitations TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL,doc_role TEXT,addendum_no INTEGER,issued_at TEXT);
CREATE TABLE procurement_stage_runs(id TEXT PRIMARY KEY,run_id TEXT NOT NULL,record_id TEXT NOT NULL,stage TEXT NOT NULL,stage_key TEXT NOT NULL,bundle_id TEXT,template_id TEXT NOT NULL,template_version INTEGER NOT NULL,model TEXT,status TEXT NOT NULL,quality TEXT,is_current INTEGER NOT NULL DEFAULT 0,summary TEXT,output TEXT,coverage TEXT,usage TEXT,issues TEXT NOT NULL DEFAULT '[]',rejected_raw TEXT,error TEXT,started_at TEXT NOT NULL,finished_at TEXT);
CREATE TABLE procurement_requirements(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,lot_id TEXT,stage_run_id TEXT NOT NULL,ordinal INTEGER NOT NULL,text TEXT NOT NULL,strength TEXT NOT NULL,category TEXT NOT NULL,actor TEXT,required_by TEXT,condition_text TEXT,grounding TEXT NOT NULL,supersedes TEXT NOT NULL DEFAULT '[]',conflicts TEXT NOT NULL DEFAULT '[]',created_at TEXT NOT NULL);
CREATE TABLE procurement_facts(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,lot_id TEXT,stage_run_id TEXT NOT NULL,field_key TEXT NOT NULL,semantic_type TEXT NOT NULL,status TEXT NOT NULL,value TEXT,grounding TEXT NOT NULL,created_at TEXT NOT NULL,field_def TEXT,proposed_label TEXT,value_type TEXT,source_rank INTEGER,qualifier TEXT);
CREATE TABLE procurement_spans(id TEXT PRIMARY KEY,record_id TEXT NOT NULL,target_type TEXT NOT NULL,target_id TEXT NOT NULL,extraction_id TEXT NOT NULL,text_sha256 TEXT NOT NULL,start_cp INTEGER,end_cp INTEGER,quote TEXT NOT NULL,page INTEGER,heading TEXT,alignment TEXT NOT NULL);
CREATE TABLE procurement_review_state(target_type TEXT NOT NULL,target_id TEXT NOT NULL,record_id TEXT NOT NULL,state TEXT NOT NULL,value TEXT,revision INTEGER NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(target_type,target_id));
CREATE TABLE procurement_field_defs(key TEXT PRIMARY KEY,label TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',value_type TEXT NOT NULL,config TEXT NOT NULL DEFAULT '{}',group_key TEXT,status TEXT NOT NULL,merged_into TEXT,portal_binding TEXT,aliases TEXT NOT NULL DEFAULT '[]',seen_records INTEGER NOT NULL DEFAULT 0,seen_observations INTEGER NOT NULL DEFAULT 0,first_seen_at TEXT,promoted_at TEXT,promoted_by TEXT,version INTEGER NOT NULL DEFAULT 1);
CREATE TABLE procurement_field_values(record_id TEXT NOT NULL,field_def TEXT NOT NULL,lot_id TEXT NOT NULL DEFAULT '',state TEXT NOT NULL,value TEXT,value_type TEXT,num_key REAL,text_key TEXT,unit TEXT,qualifier TEXT,variants TEXT NOT NULL DEFAULT '[]',winning_fact_id TEXT,contributing_fact_ids TEXT NOT NULL DEFAULT '[]',superseded_fact_ids TEXT NOT NULL DEFAULT '[]',portal_value TEXT,discrepancy TEXT,stage_run_id TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(record_id,field_def,lot_id));`);
const T = '2026-12-01T00:00:00Z';
// The registry seed (as the v3 migration freezes it) plus one discovered and one retired field.
const defs = db.prepare('INSERT INTO procurement_field_defs(key,label,description,value_type,config,group_key,status,merged_into,aliases,seen_records,seen_observations,first_seen_at,version) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
for (const seed of core.FIELD_REGISTRY_SEED) defs.run(seed.key, seed.label, seed.description, seed.valueType, JSON.stringify(seed.config), seed.groupKey, 'canonical', null, JSON.stringify(seed.aliases), 0, 0, null, 1);
defs.run('warranty.period', 'Warranty period', '', 'duration', '{}', null, 'discovered', null, '[]', 2, 3, T, 1);
defs.run('parking.permit', 'Parking permit', '', 'text', '{}', null, 'retired', null, '[]', 0, 0, T, 2);
const record = (id: string, title: string) => db.query('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id, 'opportunity', title, JSON.stringify({ title, issuedBy: 'City', closingAt: '2026-07-10T22:00:00.000Z' }), 'h', T);
for (const [id, title] of [['n1', 'Roof replacement'], ['n2', 'Bridge repair'], ['n3', 'Legacy notice'], ['n4', 'Portal only']]) record(id, title);
const run = (id: string, recordId: string) => db.query("INSERT INTO procurement_stage_runs(id,run_id,record_id,stage,stage_key,template_id,template_version,status,quality,is_current,started_at,finished_at) VALUES(?,'r',?,'extract',?,'procurement.extract',2,'succeeded','valid',1,?,?)").run(id, recordId, id, T, T);
run('x1', 'n1'); run('x2', 'n2'); run('x3', 'n3'); run('x4', 'n4');
db.query("INSERT INTO documents(id,record_id,url,name,sha256,text,status,updated_at) VALUES('d1','n1','u','Addendum 1.pdf','s1','',?, ?)").run('saved', T);
db.query("INSERT INTO procurement_extractions(id,record_id,document_id,source_kind,sha256,name,extractor_version,text,text_sha256,code_points,status,created_at) VALUES('e1','n1','d1','document','s1','Addendum 1.pdf','host-text-v1','x','t1',1,'readable',?),('e0','n1',NULL,'notice','s0','Notice','notice-view-v1','x','t0',1,'readable',?)").run(T, T);
const money = (n: number) => ({ lower: n, upper: n, currency: 'CAD', basis: 'total_contract', taxBasis: 'unknown', raw: `$${n}` });
const fact = (id: string, recordId: string, run: string, fieldKey: string, fieldDef: string | null, semantic: string, value: unknown, extra: { status?: string; rank?: number; valueType?: string | null; grounding?: string; label?: string } = {}) =>
  db.query('INSERT INTO procurement_facts(id,record_id,lot_id,stage_run_id,field_key,semantic_type,status,value,grounding,created_at,field_def,proposed_label,value_type,source_rank) VALUES(?,?,NULL,?,?,?,?,?,?,?,?,?,?,?)')
    .run(id, recordId, run, fieldKey, semantic, extra.status ?? 'stated', JSON.stringify(value), extra.grounding ?? 'exact', T, fieldDef, extra.label ?? null, extra.valueType === undefined ? null : extra.valueType, extra.rank ?? null);
const span = (id: string, factId: string, recordId: string, extraction: string, quote: string, page: number | null = null) => db.query("INSERT INTO procurement_spans VALUES(?,?,'fact',?,?,'t',0,1,?,?,NULL,'exact')").run(id, recordId, factId, extraction, quote, page);
const value = (recordId: string, key: string, state: string, v: unknown, valueType: string | null, winner: string | null, extra: { portal?: string | null; discrepancy?: string | null; superseded?: string[] } = {}) =>
  db.query('INSERT INTO procurement_field_values(record_id,field_def,lot_id,state,value,value_type,winning_fact_id,superseded_fact_ids,portal_value,discrepancy,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(recordId, key, '', state, v === null ? null : JSON.stringify(v), valueType, winner, JSON.stringify(extra.superseded ?? []), extra.portal ?? null, extra.discrepancy ?? null, T);
// n1: reconciled. Budget: the addendum (rank 2) replaced the base document (rank 1): two values, but no conflict.
fact('f1b1', 'n1', 'x1', 'budget', 'budget', 'money:buyer_budget', money(100), { rank: 1, valueType: 'money' });
fact('f1b2', 'n1', 'x1', 'budget', 'budget', 'money:buyer_budget', money(120), { rank: 2, valueType: 'money' });
fact('f1c', 'n1', 'x1', 'closing_date', 'closing_date', 'date', { raw: 'Dec 11, 2026 2:00 PM', precision: 'instant', iso: '2026-12-11T22:00:00.000Z', zone: 'America/Vancouver' }, { rank: 0, valueType: 'date' });
fact('f1i', 'n1', 'x1', 'other', 'insurance.cgl', 'money:insurance_limit', money(5_000_000), { rank: 1, valueType: 'money', grounding: 'unverified' });
fact('f1w', 'n1', 'x1', 'other', 'warranty.period', 'duration', { amount: 2, unit: 'year', months: 24, from: null, extensions: [], raw: 'two years' }, { rank: 1, valueType: 'duration', label: 'Warranty' });
span('s1b', 'f1b2', 'n1', 'e1', 'The budget is revised to $120.', 3); span('s1w', 'f1w', 'n1', 'e1', 'Warranty: two years from substantial completion.'); span('s1c', 'f1c', 'n1', 'e0', 'Closing Dec 11, 2026 2:00 PM');
value('n1', 'budget', 'superseded_resolved', money(120), 'money', 'f1b2', { superseded: ['f1b1'] });
value('n1', 'closing_date', 'resolved', { raw: 'Dec 11, 2026 2:00 PM', precision: 'instant', iso: '2026-12-11T22:00:00.000Z', zone: 'America/Vancouver' }, 'date', 'f1c', { portal: '2026-07-10T22:00:00.000Z', discrepancy: 'differs' });
value('n1', 'insurance.cgl', 'resolved', money(5_000_000), 'money', 'f1i');
value('n1', 'warranty.period', 'resolved', { amount: 2, unit: 'year', months: 24, from: null, extensions: [], raw: 'two years' }, 'duration', 'f1w');
// n2: reconciled, budget conflicting at the same rank.
fact('f2a', 'n2', 'x2', 'budget', 'budget', 'money:buyer_budget', money(1), { rank: 1, valueType: 'money' });
fact('f2b', 'n2', 'x2', 'budget', 'budget', 'money:buyer_budget', money(2), { rank: 1, valueType: 'money' });
fact('f2w', 'n2', 'x2', 'other', 'warranty.period', 'text', 'one year', { rank: 1, valueType: 'text' });
span('s2w', 'f2w', 'n2', 'e1', 'One year warranty applies.');
value('n2', 'budget', 'conflicting', null, null, null);
// n3: v1 extraction, never reconciled: fact-based cells and a fact-based conflict.
fact('f3a', 'n3', 'x3', 'budget', null, 'money:buyer_budget', money(10)); fact('f3b', 'n3', 'x3', 'budget', null, 'money:buyer_budget', money(20));
fact('f3c', 'n3', 'x3', 'closing_date', null, 'date', { raw: '2026-12-01', precision: 'date' });
// n4: reconciled with only a listing value for the closing date.
fact('f4q', 'n4', 'x4', 'questions_deadline', null, 'date', null, { status: 'not_reviewed' });
value('n4', 'closing_date', 'not_found', null, null, null, { portal: '2026-07-10T22:00:00.000Z', discrepancy: 'docs_missing' });
db.close();

test('reads the registry, discovered fields first, and its observation counts', async () => {
  const list = (await fq.readFieldDefs())!;
  expect(list[0]).toMatchObject({ key: 'warranty.period', status: 'discovered', seenRecords: 2, version: 1 });
  expect(list.at(-1)).toMatchObject({ key: 'parking.permit', status: 'retired' });
  expect(list.find(def => def.key === 'closing_date')!.aliases).toContain('closing_time');
  const stats = await fq.readFieldStats();
  const warranty = list.find(def => def.key === 'warranty.period')!;
  // Two observations: one a valid duration, one stored as text.
  expect(fq.fieldStats(warranty, stats.get('warranty.period'))).toEqual({ observations: 2, typed: 1 });
  expect(fq.fieldStats(list.find(def => def.key === 'budget')!, stats.get('budget'))).toEqual({ observations: 4, typed: 4 });
});

test('suggests promotion only for discovered fields seen often with mostly valid values', () => {
  const def = { status: 'discovered' as const, seenRecords: 15 };
  expect(fq.suggestPromotion(def, { observations: 20, typed: 16 })).toBe(true);
  expect(fq.suggestPromotion(def, { observations: 20, typed: 15 })).toBe(false);
  expect(fq.suggestPromotion({ ...def, seenRecords: 14 }, { observations: 20, typed: 20 })).toBe(false);
  expect(fq.suggestPromotion({ ...def, status: 'canonical' as never }, { observations: 20, typed: 20 })).toBe(false);
  expect(fq.suggestPromotion(def, { observations: 0, typed: 0 })).toBe(false);
});

test('offers only the actions the host allows, and merge targets that accept the value type', async () => {
  const list = (await fq.readFieldDefs())!, byKey = new Map(list.map(def => [def.key, def]));
  expect(fq.fieldActions(byKey.get('warranty.period')!)).toEqual({ promote: true, merge: true, retire: true });
  expect(fq.fieldActions(byKey.get('budget')!)).toEqual({ promote: false, merge: false, retire: false });
  expect(fq.fieldActions(byKey.get('insurance.cgl')!)).toEqual({ promote: false, merge: true, retire: true });
  expect(fq.fieldActions(byKey.get('parking.permit')!)).toEqual({ promote: false, merge: false, retire: false });
  const targets = fq.mergeTargets(byKey.get('warranty.period')!, list).map(def => def.key);
  expect(targets).toContain('contract_duration');
  expect(targets.every(key => (core.acceptedTypes(byKey.get(key)!) as string[]).includes('duration'))).toBe(true);
  expect(targets).not.toContain('warranty.period'); expect(targets).not.toContain('parking.permit'); expect(targets).not.toContain('other');
});

test('samples one quoted observation per notice', async () => {
  const samples = await fq.readFieldSamples('warranty.period');
  expect(samples.map(s => [s.recordId, s.quote])).toEqual(expect.arrayContaining([['n1', 'Warranty: two years from substantial completion.'], ['n2', 'One year warranty applies.']]));
  expect(samples).toHaveLength(2);
  // v1 facts (no field_def) are found by their legacy key.
  expect((await fq.readFieldSamples('budget')).map(s => s.recordId).sort()).toEqual(['n1', 'n2', 'n3']);
  expect(fq.pickSamples([{ recordId: 'a', quote: null }, { recordId: 'a', quote: 'q' }, { recordId: 'b', quote: null }] as any, 3).map(s => [s.recordId, s.quote])).toEqual([['a', 'q'], ['b', null]]);
});

test("reads a notice's resolved fields with their source, state and listing comparison", async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  expect(rows.map(row => row.fieldKey)).toEqual(['closing_date', 'budget', 'insurance.cgl', 'warranty.period']);
  const [closing, budget] = rows;
  expect(budget).toMatchObject({ state: 'superseded_resolved', superseded: 1, documentId: 'd1', sourceName: 'Addendum 1.pdf', sourceKind: 'document', quote: 'The budget is revised to $120.', page: 3 });
  expect(budget!.rendered).toMatchObject({ text: '$120 CAD', tone: 'info' });
  expect(budget!.rendered.detail).toContain('superseded an earlier statement');
  expect(closing).toMatchObject({ sourceKind: 'notice', discrepancy: 'differs' });
  expect(fq.discrepancyText(closing!.discrepancy, closing!.portalValue, 'BC Bid')).toEqual({ text: 'BC Bid says 2026-07-10 15:00 (BC time)', tone: 'needs_information' });
  expect(rows.find(row => row.fieldKey === 'warranty.period')!.rendered.text).toBe('2 years');
  expect(await fq.readNoticeFieldValues('n3')).toEqual([]);
});

test('explains a declared mismatch in one sentence with the field label', () => {
  expect(fq.mismatchText({ fieldKey: 'closing_date', label: 'Closing date', documentValue: '2026-12-11 14:00', portalValue: '2026-07-10T22:00:00.000Z', winningFactId: 'f' }, 'BC Bid'))
    .toBe('Closing date: BC Bid says 2026-07-10 15:00 (BC time); the documents say 2026-12-11 14:00.');
  expect(fq.mismatchText({ fieldKey: 'budget', documentValue: '$5', portalValue: null }, 'the listing')).toBe('budget: the listing says nothing; the documents say $5.');
});

test('grid columns: the closing date and original fields with values first, then registered fields with resolved values; legacy without a registry', async () => {
  const columns = await ev.readGridColumns(read);
  expect(columns.registry).toBe(true);
  // Original fields without a resolved value drop out (the closing date stays); warranty.period is only discovered.
  expect(columns.defaults.map(column => column.key)).toEqual(['closing_date', 'budget', 'insurance.cgl']);
  expect(columns.defaults[1]).toMatchObject({ key: 'budget', label: 'Buyer budget' });
  expect(columns.available.some(column => column.key === 'holdback')).toBe(true);
  expect(ev.chosenColumns(columns, 'holdback,budget,unknown').map(column => column.key)).toEqual(['budget', 'holdback']);
  expect(ev.chosenColumns(columns, 'unknown')).toBe(columns.defaults);
  expect(ev.colsParam(columns, columns.defaults.map(column => column.key))).toBeNull();
  const missing = async () => { throw new Error('no such table: procurement_field_defs'); };
  expect(await ev.readGridColumns(missing as never)).toEqual({ registry: false, available: [], defaults: ev.LEGACY_COLUMNS });
  expect(await fq.readFieldDefs()).not.toBeNull();
});

test('registry grid: resolved values render with renderValue and the SQL problem filters match the cells', async () => {
  const columns = await ev.readGridColumns(read), scope = { columns: [...columns.defaults, ...['questions_deadline', 'holdback'].map(key => columns.available.find(c => c.key === key) ?? ev.LEGACY_COLUMNS.find(c => c.key === key)!)], registry: true };
  const everything = await ev.readGridPage(scope, {}, 200, read);
  expect(everything.rows.map(row => row.id)).toEqual(['n1', 'n2', 'n3', 'n4']);
  const cell = (id: string, key: string) => everything.rows.find(row => row.id === id)!.cells.find(c => c.field === key)!;
  expect(cell('n1', 'budget')).toMatchObject({ state: 'proposed', factId: 'f1b2', display: { text: '$120 CAD' } });
  expect(cell('n1', 'budget').problems.has('conflicting')).toBe(false);   // superseded by the addendum, not a conflict
  expect(cell('n1', 'closing_date').display.detail).toContain('Listing says 2026-07-10 15:00');
  // A readable date in the cell; the zone basis moves to the tooltip, the listing difference stays visible.
  expect(cell('n1', 'closing_date').display).toMatchObject({ text: 'Dec 11, 2026 · 2:00 PM', tip: 'America/Vancouver' });
  expect(cell('n1', 'closing_date').display.detail).not.toContain('America/Vancouver');
  expect(cell('n1', 'closing_date').value).toContain('America/Vancouver');   // the export keeps it
  expect(cell('n1', 'insurance.cgl')).toMatchObject({ state: 'ungrounded', factId: 'f1i' });
  expect(cell('n2', 'budget')).toMatchObject({ state: 'conflicting', display: { text: 'Sources disagree', detail: '' } });
  expect(cell('n1', 'budget').display.detail).not.toContain('superseded');
  expect(cell('n3', 'budget')).toMatchObject({ state: 'conflicting' });                       // not reconciled: fact-based
  expect(cell('n3', 'closing_date').display.text).toBe('Dec 1, 2026');
  expect(cell('n4', 'closing_date')).toMatchObject({ state: 'not_found' });
  expect(cell('n4', 'closing_date').display.detail).toContain('Listing: 2026-07-10 15:00');
  expect(cell('n4', 'questions_deadline')).toMatchObject({ state: 'not_reviewed' });
  for (const field of [undefined, ...scope.columns.map(column => column.key)]) {
    const counts = await ev.readProblemCounts(field, scope, read);
    for (const problem of ev.PROBLEMS) {
      const expected = everything.rows.filter(row => row.cells.some(c => (!field || c.field === field) && c.problems.has(problem))).map(row => row.id);
      const page = await ev.readGridPage({ ...scope, problem, field }, {}, 200, read);
      expect({ field, problem, ids: page.rows.map(row => row.id) }).toEqual({ field, problem, ids: expected });
      expect({ field, problem, count: Number(counts[problem]) }).toEqual({ field, problem, count: expected.length });
    }
  }
  const header = ev.evidenceExportHeader(scope.columns), exported = ev.evidenceExportRow(everything.rows[0]!);
  expect(header).toContain('insurance.cgl.value'); expect(exported).toHaveLength(header.length);
});

test('every statement passes the bridge, including the widest column choice', () => {
  const keys = Array.from({ length: ev.MAX_GRID_COLUMNS }, (_, i) => `experience.similar_projects_${i}`);
  const scope = { columns: keys.map(key => ({ key, label: key, def: null })), registry: true };
  const all = [...ev.problemCountStatements(undefined, scope), ...ev.PROBLEMS.map(problem => ev.gridPageSql({ ...scope, problem }, { after: 'x' }).sql), ev.FACTS_SQL(50, scope), ev.FIELD_VALUES_SQL(50)];
  for (const statement of all) {
    expect(() => validateCatalogSelect(statement, ['x', 1])).not.toThrow();
    expect(statement.length).toBeLessThan(10_000);
  }
  expect(statements.every(statement => !/\bcontent\b/i.test(statement))).toBe(true);
});

test('a notice shows each value once, by category, with the state said once', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  // The discovered warranty field has no stored group: core infers one from its key and label.
  expect(rows.find(row => row.fieldKey === 'warranty.period')!.groupKey).toBe('delivery');
  expect(fq.groupRows(rows).map(group => group.group)).toEqual(['schedule', 'commercial', 'insurance', 'delivery']);
  const budget = rows.find(row => row.fieldKey === 'budget')!;
  const line = fq.valueLine(budget);
  expect(line.chip).toMatchObject({ text: 'Updated by a later document', title: 'Replaced 1 earlier statement' });
  expect(line.note ?? '').not.toContain('superseded');
  expect(fq.valueLine({ ...budget, state: 'explicitly_absent' })).toMatchObject({ text: 'Stated as not provided', note: null, chip: null });
  expect(fq.valueLine({ ...budget, state: 'conflicting' })).toMatchObject({ text: 'Sources disagree', note: null });
  // Two rows that would read the same collapse into one.
  expect(fq.uniqueRows([budget, { ...budget, fieldKey: 'budget_copy' }])).toHaveLength(1);
  // A differently named field quoting the same passage with the same value is the same statement: shown once.
  expect(fq.uniqueRows([budget, { ...budget, fieldKey: 'other_budget', label: 'Other budget' }])).toHaveLength(1);
  expect(fq.uniqueRows([budget, { ...budget, fieldKey: 'other_budget', label: 'Other budget', quote: null }])).toHaveLength(2);
});

test('lists the statements behind a conflicting value with their sources', async () => {
  const row = { fieldKey: 'budget', label: 'Buyer budget', defType: 'money' as const, contributingFactIds: ['f1b1', 'f1b2'] };
  const candidates = await fq.readFieldCandidates('n1', row);
  expect(candidates).toHaveLength(2);
  expect(candidates.find(c => c.id === 'f1b2')).toMatchObject({ page: 3, documentId: 'd1', source: 'Addendum 1.pdf', quote: 'The budget is revised to $120.' });
  expect(await fq.readFieldCandidates('n1', { ...row, contributingFactIds: [] })).toEqual([]);
});

test('names a saved file by its title, not the repeated file name', () => {
  expect(fq.sourceTitle('Amendment # 3- CNV Website Replacement RFP - Amendment # 3 - CNV Website Replacement RFP.docx')).toBe('Amendment # 3- CNV Website Replacement RFP');
  expect(fq.sourceTitle('Website Replacement RFP - Website_Redesign_RFP_October_2026.pdf')).toBe('Website Replacement RFP');
  expect(fq.sourceTitle('Addendum 1.pdf')).toBe('Addendum 1.pdf');
  expect(fq.sourceTitle('Amendment # 4 - CNV Website Replacement RFP')).toBe('Amendment # 4 - CNV Website Replacement RFP');
  expect(fq.sourceTitle(null)).toBeNull();
});

test('a revision suffix in the filename does not repeat the attachment title', () => {
  expect(fq.sourceTitle('Kootenay Lake Bridge RFQ - KootenayLakeBridge RFQ - Nov 16 Final.pdf')).toBe('Kootenay Lake Bridge RFQ');
});

test('generic RFP attachment names do not hide distinct named parts', () => {
  expect(fq.sourceTitle('RFP Documents - Part I RFP Instructions.pdf')).toBe('Part I RFP Instructions');
  expect(fq.sourceTitle('RFP Documents - Part III-B Form of Contract - Software.pdf')).toBe('Part III-B Form of Contract - Software');
});

test('spots a discovered field that is another spelling of an existing one', async () => {
  const list = (await fq.readFieldDefs())!;
  const base = list.find(def => def.key === 'warranty.period')!;
  const twin = { ...base, key: 'period_warranty', seenRecords: 1 }, sameLabel = { ...base, key: 'guarantee.length', label: 'Warranty period', seenRecords: 1 };
  expect(fq.likelyDuplicate(twin, [...list, twin])?.key).toBe('warranty.period');
  expect(fq.likelyDuplicate(sameLabel, [...list, sameLabel])?.key).toBe('warranty.period');
  // The better-seen spelling is never pointed at the lesser one, and registered fields have no twin.
  expect(fq.likelyDuplicate(base, [...list, twin])).toBeNull();
  expect(fq.likelyDuplicate(list.find(def => def.key === 'budget')!, list)).toBeNull();
  // Registered fields are preferred: an alias-free canonical key with the same words wins.
  const cgl = { ...base, key: 'cgl.insurance', label: 'CGL', valueType: 'money' as const };
  expect(fq.likelyDuplicate(cgl, [...list, cgl])?.key).toBe('insurance.cgl');
});

test('a second field resting on the same statement is shown once, registered fields first', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  const warranty = rows.find(row => row.fieldKey === 'warranty.period')!;
  const copy = { ...warranty, fieldKey: 'guarantee.length', label: 'Guarantee length', defStatus: 'discovered' };
  const registered = { ...warranty, fieldKey: 'warranty.registered', label: 'Warranty', defStatus: 'canonical' };
  expect(fq.uniqueRows([copy, registered]).map(row => row.fieldKey)).toEqual(['warranty.registered']);
  // Same value from a different passage is a different statement: both stay.
  expect(fq.uniqueRows([warranty, { ...copy, quote: 'Another passage' }])).toHaveLength(2);
});

test('the review panel names a v3 fact by its registry label and reads its typed value', async () => {
  const nq = await import('./notice-queries');
  const item = (await nq.readInspectorItem('n1', { type: 'fact', id: 'f1w' }))!;
  expect(nq.factFieldName(item.fact!)).toBe('Warranty period');
  expect(nq.factValueText(item.fact!)).not.toContain('{');
  expect(nq.factValueText({ ...item.fact!, valueType: 'list', value: { items: [{ text: 'Business licence', qualifier: null }, { text: 'SOC 2', qualifier: 'partner_can_satisfy' }] } })).toContain('Business licence');
  expect(nq.factValueText({ ...item.fact!, valueType: 'list', value: { items: [{ text: 'Business licence', qualifier: null }] } })).not.toContain('"');
  expect(nq.fieldName('service_level.rpo')).toBe('Service level rpo');
  expect(core.renderValue('text', { raw: 'City of Delta' }, 'resolved').text).toBe('City of Delta');
  expect(core.renderValue('text', { name: 'Pat', role_title: 'Buyer' }, 'resolved').text).toBe('name: Pat · role title: Buyer');
});

test('default grid columns: the closing date, then the fields stated in the most notices, at most DEFAULT_GRID_COLUMNS', () => {
  const rows = [...ev.GRID_FIELDS.map(key => ({ key, label: key, valueType: 'text', valueRows: key === 'closing_date' ? 5 : 0 })),
    ...Array.from({ length: 20 }, (_, i) => ({ key: `f${String(i).padStart(2, '0')}`, label: `Field ${i}`, valueType: 'text', groupKey: 'other', valueRows: i % 4 }))];
  const { defaults, available } = ev.gridColumns(rows);
  expect(defaults).toHaveLength(ev.DEFAULT_GRID_COLUMNS);
  expect(defaults[0]!.key).toBe('closing_date');
  expect(defaults.some(column => column.key === 'budget')).toBe(false);                        // no values anywhere
  // Every field left out has no more values than any field shown.
  const shown = new Set(defaults.map(column => column.key)), rows_ = (column: unknown) => (column as { valueRows: number }).valueRows;
  expect(Math.min(...defaults.slice(1).map(rows_))).toBeGreaterThanOrEqual(Math.max(...available.filter(column => !shown.has(column.key)).map(rows_)));
  expect(available.filter(column => column.valueRows > 0).length).toBeGreaterThan(defaults.length);   // the rest stay pickable
});

test('qualified values: the same amount under a re-worded qualifier is one line; different amounts or qualifiers stay', () => {
  const v = (qualifier: string, text: string) => ({ qualifier, text });
  const kept = fq.uniqueVariants([v('modified exam add-on', '$50'), v('modified exam surcharge (with reader, with time extension)', '$50'), v('3 hour exam session', '$200'), v('4 hour exam session', '$250'), v('initial training session', '$100'), v('shadowing session (new Contractor)', '$100')], x => x.text);
  expect(kept.map(x => x.qualifier)).toEqual(['modified exam surcharge (with reader, with time extension)', '3 hour exam session', '4 hour exam session', 'initial training session', 'shadowing session (new Contractor)']);
});

test('to check: an open conflict, an unchecked listing disagreement or an off-list option; a person’s review settles each', () => {
  const base = { state: 'resolved' as const, discrepancy: null as string | null, defType: 'text' as const, value: 'x' as unknown, winningReview: null as string | null };
  expect(fq.fieldProblem(base)).toBeNull();
  expect(fq.fieldProblem({ ...base, state: 'conflicting' as never })).toBe('conflict');
  expect(fq.fieldProblem({ ...base, discrepancy: 'differs' })).toBe('listing');
  expect(fq.fieldProblem({ ...base, discrepancy: 'differs', winningReview: 'accepted' })).toBeNull();
  expect(fq.fieldProblem({ ...base, defType: 'enum' as never, value: { option: null, raw: 'No supplier registration is required' } })).toBe('option');
  expect(fq.fieldProblem({ ...base, defType: 'enum' as never, value: { option: 'none', raw: 'A site meeting will NOT be held' } })).toBeNull();
  expect(fq.fieldProblem({ ...base, defType: 'enum' as never, value: { option: null, raw: 'x' }, winningReview: 'corrected' })).toBeNull();
});

test('a proposed field holding the same date or duration under a related name is folded into the other', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  const warranty = rows.find(row => row.fieldKey === 'warranty.period')!;
  const date = (raw: string, iso: string) => ({ raw, precision: 'date', iso: null, date: iso, zone: 'America/Vancouver', zoneBasis: 'default' });
  const award = { ...warranty, fieldKey: 'award.expected_date', label: 'Expected award date', defStatus: 'discovered', valueType: 'date' as const, defType: 'date' as const, value: date('January 15, 2027', '2027-01-15'), quote: 'Expected order date: January 15, 2027', rendered: { ...warranty.rendered, text: 'Jan 15, 2027' } };
  const anticipated = { ...award, fieldKey: 'anticipated_award_date', label: 'Anticipated award date', quote: 'Anticipated Execution of Purchase Order: January 15, 2027', rendered: { ...award.rendered, text: '2027-01-15' } };
  const [kept, ...rest] = fq.uniqueRows([award, anticipated]);
  expect(rest).toHaveLength(0);
  expect(kept.alsoFiledAs).toEqual(['Anticipated award date']);
  // Same day, different things: a questions deadline and an addenda deadline both stay.
  const questions = { ...award, fieldKey: 'questions_deadline', label: 'Questions deadline', defStatus: 'canonical' };
  const addenda = { ...award, fieldKey: 'addenda_deadline', label: 'Addenda deadline', quote: 'Last addendum: January 15, 2027' };
  expect(fq.uniqueRows([questions, addenda])).toHaveLength(2);
  // One passage read twice with slightly different wording of the start ("after receipt…" / "receipt…").
  const turnaround = (key: string, label: string, from: string) => ({ ...warranty, fieldKey: key, label, defStatus: 'discovered', valueType: 'duration' as const, defType: 'duration' as const, value: { amount: 10, unit: 'day', months: null, from, extensions: [], raw: 'ten (10) business days' }, quote: 'guarantee return within ten (10) business days after receipt by the', rendered: { ...warranty.rendered, text: `10 days from ${from}` } });
  expect(fq.uniqueRows([turnaround('service.repair_turnaround', 'Repair turnaround', 'after receipt'), turnaround('warranty.repair_turnaround', 'Warranty repair turnaround', 'receipt')])).toHaveLength(1);
  // A registered field is never folded away.
  expect(fq.uniqueRows([{ ...award, defStatus: 'canonical' }, { ...anticipated, defStatus: 'canonical' }])).toHaveLength(2);
});

test('equal amounts under fields that only share a category word are not folded', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  const warranty = rows.find(row => row.fieldKey === 'warranty.period')!;
  const money = (key: string, label: string, quote: string) => ({ ...warranty, fieldKey: key, label, defStatus: 'discovered', valueType: 'money' as const, defType: 'money' as const, value: { lower: 2000000, upper: null }, quote, rendered: { ...warranty.rendered, text: '$2,000,000' } });
  expect(fq.uniqueRows([money('insurance.umbrella', 'Umbrella insurance', 'Umbrella: $2,000,000'), money('insurance.auto', 'Automobile insurance', 'Automobile liability: $2,000,000')])).toHaveLength(2);
});

test('one area under three proposed names is shown once; a different area stays', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  const warranty = rows.find(row => row.fieldKey === 'warranty.period')!;
  const area = (key: string, label: string, n: number) => ({ ...warranty, fieldKey: key, label, defStatus: 'discovered', valueType: 'number' as const, defType: 'number' as const, value: { n, unit: 'ha' }, quote: `${key} ${n}`, rendered: { ...warranty.rendered, text: `${n} ha` } });
  const out = fq.uniqueRows([area('scope.area_hectares', 'Area (hectares)', 3.17), area('scope.treatment_area', 'Treatment area', 3.17), area('site.treatment_area', 'Site treatment area', 3.170602), area('site.area', 'Site area', 14.31)]);
  expect(out.map(r => r.fieldKey)).toEqual(['scope.area_hectares', 'site.area']);
  expect(out[0]!.alsoFiledAs).toEqual(['Treatment area', 'Site treatment area']);
});

test('lists fold only when they hold the same items; a note on one side does not block a fold', async () => {
  const rows = (await fq.readNoticeFieldValues('n1'))!;
  const warranty = rows.find(row => row.fieldKey === 'warranty.period')!;
  const list = (key: string, label: string, items: string[]) => ({ ...warranty, fieldKey: key, label, defStatus: 'discovered', valueType: 'list' as const, defType: 'list' as const, value: { items: items.map(text => ({ text, qualifier: null })) }, quote: `${key}`, rendered: { ...warranty.rendered, text: `${items.length} items` } });
  expect(fq.uniqueRows([list('personnel.positions', 'Positions', ['Developer', 'Architect']), list('resources.positions', 'Required positions', ['Architect', 'Developer'])])).toHaveLength(1);
  expect(fq.uniqueRows([list('personnel.positions', 'Positions', ['Developer', 'Architect']), list('resources.positions', 'Required positions', ['Tester', 'Analyst'])])).toHaveLength(2);
  const date = { raw: 'January 15, 2027', precision: 'date', iso: null, date: '2027-01-15', zone: 'America/Vancouver', zoneBasis: 'default' };
  const award = { ...warranty, fieldKey: 'award.expected_date', label: 'Expected award/order date', defStatus: 'discovered', valueType: 'date' as const, defType: 'date' as const, value: date, quote: 'Expected order date', rendered: { ...warranty.rendered, text: '2027-01-15' } };
  const noted = { ...award, fieldKey: 'anticipated_award_date', label: 'Anticipated contract award date', qualifier: 'Anticipated execution of purchase order', quote: 'Anticipated Execution' };
  expect(fq.uniqueRows([award, noted])).toHaveLength(1);
});

test('credential variants repeat neither the main list nor a generic item count', () => {
  const preferred = [
    { text: 'IMSA Work Zone Traffic Safety Certification', qualifier: 'preferred' },
    { text: 'Traffic Signal Field Technician 2', qualifier: 'preferred' },
  ];
  const row: Parameters<typeof fq.fieldVariantLines>[0] = {
    defType: 'list', valueType: 'list',
    value: { items: [...preferred, { text: 'Delta business licence', qualifier: null }] },
    variants: [{ qualifier: 'preferred', state: 'resolved', valueType: 'list', value: { items: preferred }, factId: null }],
  };
  expect(fq.fieldVariantLines(row)).toEqual([]);
  row.variants.push({ qualifier: 'mandatory', state: 'resolved', valueType: 'list', value: { items: [
    { text: 'Ticketed journeyman electrician', qualifier: 'mandatory' },
    { text: 'WorkSafeBC registration', qualifier: null },
  ] }, factId: null });
  expect(fq.fieldVariantLines(row)).toEqual([{ qualifier: 'mandatory', text: 'Ticketed journeyman electrician; WorkSafeBC registration' }]);
});

test('related duration rows with business and calendar days stay separate', async () => {
  const [base] = (await fq.readNoticeFieldValues('n1'))!;
  const period = (key: string, label: string, raw: string) => ({
    ...base, fieldKey: key, label, defStatus: 'discovered', defType: 'duration' as const,
    valueType: 'duration' as const, value: { amount: 3, unit: 'day', raw }, quote: null,
    rendered: { ...base.rendered, text: raw },
  });
  expect(fq.uniqueRows([
    period('renewal.notice', 'Renewal notice', '3 business days'),
    period('renewal.notice_period', 'Renewal notice period', '3 calendar days'),
  ])).toHaveLength(2);
});

test('shows all three security requirements independently when the addendum waives them in one sentence', async () => {
  const [base] = (await fq.readNoticeFieldValues('n1'))!;
  const quote = 'A bid bond, performance bond, or labour and material payment bond is not required.';
  const bonds = [
    { fieldKey: 'security.bid_bond', label: 'Bid security (bond/deposit)' },
    { fieldKey: 'security.performance_bond', label: 'Performance security' },
    { fieldKey: 'security.labour_material_bond', label: 'Labour and material payment bond' },
  ].map(bond => ({ ...base, ...bond, defStatus: 'canonical', state: 'explicitly_absent' as const, value: null, quote, rendered: { ...base.rendered, text: 'Not provided (stated)' } }));

  const rows = fq.uniqueRows(bonds);
  expect(rows.map(row => row.fieldKey)).toEqual(bonds.map(row => row.fieldKey));
  expect(rows.map(row => fq.valueLine(row).text)).toEqual(['Not required', 'Not required', 'Not required']);
  expect(fq.valueLine({ ...bonds[0]!, quote: 'No insurance certificate was provided.' }).text).toBe('Stated as not provided');
});

test('includes the approval condition for a qualified completion date', () => {
  const raw = 'may be completed by May 31, 2027, or at another appropriate time as accepted by the RDN';
  expect(fq.fieldVariantLines({
    defType: 'date', valueType: 'date', value: null,
    variants: [{ qualifier: 'paving', state: 'resolved', valueType: 'date', value: core.parseDeadline(raw), factId: null }],
  })).toEqual([{ qualifier: 'paving', text: raw }]);
});

test('shows contact details when the official contact is a different person', () => {
  const primary = { name: 'Keona Wiley', role: 'Parks Planner', email: 'kwiley@rdn.bc.ca', phone: null };
  expect(fq.fieldVariantLines({
    defType: 'contact', valueType: 'contact', value: primary,
    variants: [{ qualifier: 'official_contact', state: 'resolved', valueType: 'contact', value: {
      name: 'Kurtis Felker', role: 'Official Contact', email: 'kfelker@rdn.bc.ca', phone: null,
    }, factId: null }],
  })).toEqual([{ qualifier: 'official_contact', text: 'Kurtis Felker · kfelker@rdn.bc.ca' }]);
});

test('shows a subcontractor qualification in words', () => {
  expect(fq.fieldVariantLines({
    defType: 'list', valueType: 'list', value: { items: [{ text: 'Red Seal Refrigeration Ticket', qualifier: 'technicians' }] },
    variants: [{ qualifier: 'red seal refrigeration', state: 'resolved', valueType: 'list', value: { items: [
      { text: 'Red Seal Refrigeration Ticket', qualifier: 'partner_can_satisfy' },
    ] }, factId: null }],
  })).toEqual([{ qualifier: 'red seal refrigeration', text: 'Red Seal Refrigeration Ticket (Partner can satisfy)' }]);
});

test('shows an explicit tax basis for a qualified money amount', () => {
  expect(fq.fieldVariantLines({
    defType: 'money', valueType: 'money', value: { lower: 485000, upper: 485000, taxBasis: 'inclusive' },
    variants: [{ qualifier: 'total value cap', state: 'resolved', valueType: 'money', value: {
      lower: null, upper: 1455000, currency: null, basis: 'total_contract', taxBasis: 'inclusive',
    }, factId: null }],
  })).toEqual([{ qualifier: 'total value cap', text: 'Up to $1,455,000 (tax inclusive)' }]);
});

test('shows the longer-warranty condition instead of displaying only the duration', () => {
  const raw = 'the longer of (i) 18 months after delivery, or (ii) the Contractor’s/manufacturer’s standard warranty period';
  expect(fq.fieldVariantLines({ defType: 'duration', valueType: 'duration', value: null, variants: [
    { qualifier: 'goods', state: 'resolved', valueType: 'duration', value: { amount: 18, unit: 'month', raw }, factId: null },
  ] })).toEqual([{ qualifier: 'goods', text: raw }]);
});

test('folds a solicitation number with and without the RFP label, keeping other numbers', async () => {
  const [base] = (await fq.readNoticeFieldValues('n1'))!;
  const row = (fieldKey: string, label: string, value: string) => ({ ...base, fieldKey, label, value,
    defStatus: 'discovered', defType: 'text' as const, valueType: 'text' as const, quote: null,
    rendered: { ...base.rendered, text: value } });
  const short = row('solicitation_number', 'Solicitation number', '2611610');
  const full = row('solicitation.reference_number', 'Solicitation reference number', 'RFP No. 2611610');
  expect(fq.uniqueRows([short, full]).map(v => v.alsoFiledAs)).toEqual([['Solicitation reference number']]);
  expect(fq.uniqueRows([short, { ...full, value: 'RFP No. 2611611' }])).toHaveLength(2);
  expect(fq.uniqueRows([{ ...short, value: 'ITQ 2611610' }, full])).toHaveLength(2);
});
