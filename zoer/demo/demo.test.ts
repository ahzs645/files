// Smoke test for the local demo's seed and mock host: `npx -y bun@1.4.4 test zoer/demo/demo.test.ts`.
// Needs the host checkout beside this repository (../zoer), like the demo itself.
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { createDemo } from './catalog';
import { DEMO_PREFIX } from './mock-host';

let demo: Awaited<ReturnType<typeof createDemo>>;
beforeAll(async () => { demo = await createDemo(Date.parse('2026-12-10T19:00:00Z')); }, 60_000);
afterAll(() => demo?.close());

const rows = async (statement: string) => ((await demo.host.request('catalog.query', { statement, parameters: [] })) as { rows: any[] }).rows;
const one = async (statement: string) => Number(Object.values((await rows(statement))[0] ?? {})[0] ?? 0);

test('seeds fictional notices, awards, documents and extractions', async () => {
  expect(demo.counts).toMatchObject({ notices: 25, awards: 8 });
  expect(await one("SELECT count(*) FROM records WHERE kind='opportunity'")).toBe(25);
  expect(await one("SELECT count(*) FROM records WHERE kind='award'")).toBe(8);
  expect(await one("SELECT count(*) FROM records WHERE json_extract(data,'$.demo') IS NOT 1")).toBe(0);
  expect(await one("SELECT count(*) FROM documents WHERE length(text)>0")).toBeGreaterThanOrEqual(5);
  expect(await one('SELECT count(DISTINCT record_id) FROM procurement_requirements')).toBe(3);
  expect(await one("SELECT count(*) FROM procurement_profile_versions")).toBe(1);
  expect(await one("SELECT count(*) FROM procurement_decisions")).toBe(2);
  // Every portal URL is on a reserved .invalid domain, so nothing can reach a real site.
  const urls = (await rows("SELECT json_extract(data,'$.detailUrl') AS url FROM records WHERE kind='opportunity'")).map(row => String(row.url));
  expect(urls.every(url => new URL(url).hostname.endsWith('.invalid'))).toBe(true);
});

test('answers the reads the workspace makes on load', async () => {
  const capabilities = await demo.host.request('host.capabilities') as Record<string, unknown>;
  expect(capabilities).toMatchObject({ version: 1, surface: 'zoer' });
  const recent = await demo.host.request('runs.recent', { limit: 30 }) as { runs: unknown[] };
  expect(recent.runs.length).toBeGreaterThan(0);
  const state = await demo.host.request('catalog.workspace', { keys: ['procurement:pursuits'] }) as { entries: unknown[] };
  expect(state.entries).toHaveLength(1);
  expect(demo.host.unknown.size).toBe(0);
});

test('writes go to the in-memory catalog', async () => {
  const id = (await rows("SELECT id FROM records WHERE kind='opportunity' ORDER BY id LIMIT 1"))[0]!.id as string;
  const key = id.replace(/^opportunity:/, '');
  await demo.host.request('action', { actionId: 'stars.set', input: { entity: 'opportunity', key, starred: true } });
  expect(await one(`SELECT json_extract(data,'$.starred') FROM records WHERE id='${id.replace(/'/g, "''")}'`)).toBe(1);
});

test('long-running and network actions are refused with a demo message, not left hanging', async () => {
  for (const [method, input] of [
    ['action', { actionId: 'procurement.collect', input: { sourceId: 'canadabuys' } }],
    ['action', { actionId: 'scrape.details', input: {} }],
    ['schedules.save', { schedules: [] }],
  ] as const) {
    const outcome = await Promise.race([
      demo.host.request(method, input).then(result => ({ result }), error => ({ error: String(error?.message ?? error) })),
      new Promise(resolve => setTimeout(() => resolve({ hung: true }), 5_000)),
    ]) as { result?: any; error?: string; hung?: boolean };
    expect(outcome.hung).toBeUndefined();
    const message = outcome.error ?? outcome.result?.run?.error ?? '';
    expect(message.startsWith(DEMO_PREFIX)).toBe(true);
  }
});

test('close removes the temporary catalog', async () => {
  const other = await createDemo();
  expect(existsSync(other.root)).toBe(true);
  other.close();
  expect(existsSync(other.root)).toBe(false);
}, 60_000);
