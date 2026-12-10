import { setStar } from '../backend';
import { sql } from './display';
import { readProcurementState, saveProcurementState } from './state-client';
import type { PursuitStage } from './state-contract';

/**
 * Bulk Shortlist and Add to pursuits for notices ticked by hand in Browse. Zoer saves each star and each pursuit as its
 * own durable run, so a bulk change is a bounded loop of single saves, each read back like the one-row buttons do. A
 * failure stops the loop and says how many were saved before it.
 */
export const BULK_TRIAGE_MAX = 50;
/** Stage a notice joins Pursuits at from Browse: the first one, before anyone has reviewed it. */
export const BULK_PURSUIT_STAGE: PursuitStage = 'Watching';

const field = (key: string) => `json_extract(data,'$.${key}')`;
const SOURCE = `coalesce(CASE WHEN ${field('sourceId')}='' THEN NULL ELSE ${field('sourceId')} END,'bc-bid')`;
export type BulkRecord = { id: string; kind: 'opportunity' | 'award'; key: string; sourceId: string; starred: boolean };

export async function readBulkRecords(ids: string[], read: typeof sql = sql): Promise<BulkRecord[]> {
  if (!ids.length) return [];
  if (ids.length > BULK_TRIAGE_MAX) throw Error(`Select at most ${BULK_TRIAGE_MAX} notices for this.`);
  const rows = await read(`SELECT id, kind, ${field('sourceKey')} AS sourceKey, ${field('importKey')} AS importKey, ${SOURCE} AS sourceId, ${field('starred')} AS starred FROM records WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  const byId = new Map(rows.map(row => [String(row.id), row]));
  return ids.map(id => byId.get(id)).filter(Boolean).map(row => ({
    id: String(row.id), kind: row.kind === 'award' ? 'award' : 'opportunity', key: String((row.kind === 'award' ? row.importKey : row.sourceKey) ?? ''),
    sourceId: String(row.sourceId), starred: row.starred === 1 || row.starred === true,
  }));
}

export type BulkResult = { changed: number; skipped: number; failed?: string };
const failure = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Shortlist (or un-shortlist) each notice not already in that state. Runs four saves at a time. */
export async function shortlistNotices(ids: string[], starred: boolean, deps: { read?: typeof sql; star?: typeof setStar } = {}): Promise<BulkResult> {
  const records = await readBulkRecords(ids, deps.read), star = deps.star ?? setStar;
  const todo = records.filter(record => record.starred !== starred && record.key);
  let changed = 0, failed: string | undefined;
  for (let i = 0; i < todo.length && !failed; i += 4) {
    const results = await Promise.allSettled(todo.slice(i, i + 4).map(record => star(record.kind, record.key, starred)));
    for (const result of results) if (result.status === 'fulfilled') changed++; else failed ??= failure(result.reason);
  }
  return { changed, skipped: records.length - todo.length, ...(failed ? { failed } : {}) };
}

/** Add each notice that is not in Pursuits yet, at `Watching`; notices already there keep their stage. */
export async function addToPursuits(ids: string[], deps: { read?: typeof sql; state?: typeof readProcurementState; save?: typeof saveProcurementState } = {}): Promise<BulkResult> {
  const records = await readBulkRecords(ids, deps.read), current = await (deps.state ?? readProcurementState)();
  const tracked = new Set(current.pursuits.map(item => item.recordId));
  const todo = records.filter(record => record.kind === 'opportunity' && !tracked.has(record.id));
  let changed = 0;
  for (const record of todo) {
    try { await (deps.save ?? saveProcurementState)({ operation: 'pursuit.upsert', recordId: record.id, sourceId: record.sourceId, stage: BULK_PURSUIT_STAGE, notes: '', expectedVersion: 0 }); changed++; }
    catch (error) { return { changed, skipped: records.length - todo.length, failed: failure(error) }; }
  }
  return { changed, skipped: records.length - todo.length };
}

/** "Shortlisted 4 notices (2 already were)." / "Saved 2 of 5, then: <error>" */
export function bulkResultText(result: BulkResult, done: string, already: string): string {
  const n = (count: number) => `${count.toLocaleString()} notice${count === 1 ? '' : 's'}`;
  if (result.failed) return `${result.changed ? `${done} ${n(result.changed)}, then stopped` : 'Nothing was saved'}: ${result.failed}`;
  if (!result.changed) return `Nothing to change: ${result.skipped === 1 ? 'the notice' : `all ${n(result.skipped)}`} ${already}.`;
  return `${done} ${n(result.changed)}${result.skipped ? ` (${result.skipped.toLocaleString()} ${already})` : ''}.`;
}
