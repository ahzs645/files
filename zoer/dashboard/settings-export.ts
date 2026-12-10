import { sql } from './procurement/display';
import { readProcurementState } from './procurement/state-client';
import { recordColumns } from './review-workspace/queue';
import { exportManifest, type ExportManifest } from './export';

/**
 * Setup › Import & export beyond the BC Bid round-trip files: every source's opportunities or awards as one CSV (the
 * same few columns for every source, read in keyset pages of saved rows), and the pursuit list. Neither is an import
 * format; each CSV comes with a manifest that says what it holds.
 */
type Kind = 'opportunity' | 'award';
const c = recordColumns();
export const ALL_SOURCE_COLUMNS = ['id', 'sourceId', 'reference', 'title', 'buyer', 'status', 'type', 'date', 'link', 'shortlisted', 'updatedAt'] as const;
export type AllSourceRow = Record<typeof ALL_SOURCE_COLUMNS[number], string | number | null>;
// The host returns at most 200 rows per statement.
const PAGE = 200;
/**
 * Rows per kind and source, for the counts beside the buttons. Grouped by the raw `sourceId` (one json_extract per row,
 * not the `source` CASE that evaluates it three times), and read in rowid ranges like Home's counts: one scan of every
 * award's JSON (~48,000 on the live catalog) can pass the host's three-second limit on a cold cache, a range cannot.
 * Missing and empty ids are BC Bid's; `readSourceCounts` merges them.
 */
export const SOURCE_COUNTS_SQL = `SELECT ${c.field('sourceId')} AS sourceId, count(*) AS total, sum(CASE WHEN ${c.field('starred')}=1 THEN 1 ELSE 0 END) AS shortlisted FROM records WHERE kind=? AND rowid>=? AND rowid<=? GROUP BY ${c.field('sourceId')}`;
/** The kind's occupied rowid ranges, from the kind index alone (no record JSON is read). */
const RANGES_SQL = 'SELECT min(rowid) AS first, max(rowid) AS last FROM records WHERE kind=? AND rowid>? GROUP BY rowid / 4096 ORDER BY last LIMIT 200';
export type SourceCount = { sourceId: string; total: number; shortlisted: number };
export async function readSourceCounts(kind: Kind, read: typeof sql = sql): Promise<SourceCount[]> {
  const ranges: [number, number][] = [];
  for (let after = -1; ;) {
    const page = await read(RANGES_SQL, [kind, after]);
    ranges.push(...page.map(row => [Number(row.first), Number(row.last)] as [number, number]));
    if (page.length < 200) break;
    after = ranges.at(-1)![1];
  }
  const merged = new Map<string, SourceCount>();
  // The last range is open-ended, so a row saved after the ranges were read still counts.
  for (const [index, [first, last]] of ranges.entries()) for (const row of await read(SOURCE_COUNTS_SQL, [kind, first, index === ranges.length - 1 ? Number.MAX_SAFE_INTEGER : last])) {
    const sourceId = row.sourceId ? String(row.sourceId) : 'bc-bid', item = merged.get(sourceId) ?? { sourceId, total: 0, shortlisted: 0 };
    item.total += Number(row.total) || 0; item.shortlisted += Number(row.shortlisted) || 0; merged.set(sourceId, item);
  }
  return [...merged.values()].sort((a, b) => b.total - a.total || a.sourceId.localeCompare(b.sourceId));
}
/** One keyset page: `date` is the closing date for opportunities and the award date for awards, as each source states it. */
export function allSourcesPageSql(kind: Kind, after: string, shortlistedOnly: boolean) {
  const reference = `coalesce(${c.field('processId')},${c.field('opportunityId')},${c.field('referenceNumber')},${c.field('solicitationNumber')},${c.field('sourceKey')})`;
  const date = kind === 'opportunity' ? c.closing : `coalesce(${c.field('awardDate')},${c.field('contractAwardDate')})`;
  return {
    sql: `SELECT id, ${c.source} AS sourceId, ${reference} AS reference, ${c.title} AS title, ${c.buyer} AS buyer, ${c.field('status')} AS status, coalesce(${c.field('type')},${c.field('opportunityType')}) AS type, ${date} AS date, coalesce(${c.field('detailUrl')},${c.field('sourceUrl')}) AS link, CASE WHEN ${c.field('starred')}=1 THEN 'yes' ELSE '' END AS shortlisted, updated_at AS updatedAt FROM records WHERE kind=? AND id>?${shortlistedOnly ? ` AND ${c.field('starred')}=1` : ''} ORDER BY id LIMIT ${PAGE}`,
    parameters: [kind, after],
  };
}
export async function readAllSources(kind: Kind, shortlistedOnly: boolean, read: typeof sql = sql): Promise<AllSourceRow[]> {
  const rows: AllSourceRow[] = [];
  for (let after = ''; ;) {
    const page = allSourcesPageSql(kind, after, shortlistedOnly), chunk = await read(page.sql, page.parameters);
    rows.push(...chunk.map(row => Object.fromEntries(ALL_SOURCE_COLUMNS.map(key => [key, row[key] ?? null])) as AllSourceRow));
    if (chunk.length < PAGE) return rows;
    after = String(chunk.at(-1)!.id);
  }
}
export function allSourcesManifest(kind: Kind, rows: number, total: number | null, shortlistedOnly: boolean, generatedAt?: string): ExportManifest {
  const noun = kind === 'award' ? 'awards' : 'opportunities';
  return exportManifest({ file: `procurement-${noun}-all-sources-${rows}-${new Date().toISOString().slice(0, 10)}.csv`, generatedAt, scope: `Every saved ${kind === 'award' ? 'award' : 'opportunity'} row from every source${shortlistedOnly ? ', shortlisted only' : ''}`,
    filters: shortlistedOnly ? { shortlisted: true } : {}, rowsExported: rows, totalMatching: total,
    notes: ['Every saved row is written, repeat listings included.', `"date" is the ${kind === 'award' ? 'award date' : 'closing date'} as the source states it; nothing is converted.`, 'This file is for reading and analysis; Import accepts BC Bid JSON only.'] });
}

export const PURSUIT_COLUMNS = ['recordId', 'sourceId', 'title', 'stage', 'notes', 'updatedAt'] as const;
/** The pursuit list as saved (newest change first). */
export async function readPursuitRows(read: typeof readProcurementState = readProcurementState) {
  const { pursuits } = await read();
  return [...pursuits].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(item => PURSUIT_COLUMNS.map(key => item[key] ?? null));
}
