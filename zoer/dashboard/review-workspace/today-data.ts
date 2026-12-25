import { sql } from '../procurement/display';
import { ACTIVE_PURSUIT_STAGES, HIDDEN_IDS_SQL, type Pursuit } from '../procurement/state-contract';
import { addDays, zoneDate } from '../procurement/deadline';
import { and, deadlineWindowSql, openSql, recordColumns, sourceSql } from './queue';

/**
 * Home "Today": what closes soon, what is new since the last visit, which pursuits have gone quiet, and whether
 * alerts ran. Read-only SQL through the host's catalog reader (one SELECT, ≤ 200 parameters, no other function
 * calls than the reader allows), plus pure helpers for the parts that come from workspace state.
 */
const r = recordColumns();
const num = (value: unknown) => Number(value ?? 0);
export const SOON_DAYS = 3;
export const QUIET_DAYS = 14;
/** Room for both run lists in `readNewSince` (2 × 90) plus scope parameters under the reader's 200. */
export const MAX_RUN_IDS = 90;
const MAX_PURSUED = 150;

/** Actions that save opportunity records and their `record_history` rows. */
export const COLLECT_ACTIONS = ['scrape.full', 'scrape.sample', 'listing.capture', 'detail.capture', 'procurement.collect', 'opportunities.import'];

/**
 * Open opportunities (all sources unless one is chosen) closing from day `fromDay` through day `days` (0 = today, Vancouver
 * calendar): pursued first, then shortlisted, then soonest. Home's agenda reads one day at a time (`days` = `fromDay`).
 */
export async function readClosingSoon(source: string, asOf: number, pursued: string[], days = SOON_DAYS, fromDay = 0, limit = 8) {
  // Same open population as Home's tiles and the agenda's day counts (hidden "not relevant" notices left out).
  const from = fromDay > 0 ? { sql: `${r.closing}>=?`, parameters: [addDays(zoneDate(asOf), fromDay)] } : null;
  const scope = and(sourceSql(source), openSql(asOf, '', { crossSource: 'exclude', source }), { sql: `${r.id} NOT IN (${HIDDEN_IDS_SQL})`, parameters: [] }, deadlineWindowSql(days, asOf), from), ids = pursued.slice(0, MAX_PURSUED);
  const rank = ids.length ? `CASE WHEN id IN (${ids.map(() => '?').join(',')}) THEN 1 ELSE 0 END` : '0';
  const [rows, [total]] = await Promise.all([
    sql(`SELECT id, ${r.title} AS title, ${r.buyer} AS buyer, ${r.closing} AS closing, ${r.source} AS sourceId, ${r.field('type')} AS type, ${r.field('amendments')} AS amendments, ${rank} AS pursued, CASE WHEN ${r.field('starred')}=1 THEN 1 ELSE 0 END AS shortlisted FROM records WHERE ${scope.sql} ORDER BY pursued DESC, shortlisted DESC, ${r.closing}, id LIMIT ${Math.max(1, Math.min(100, Math.round(limit)))}`, [...ids, ...scope.parameters]),
    sql(`SELECT count(*) AS count FROM records WHERE ${scope.sql}`, scope.parameters),
  ]);
  return { total: num(total?.count), rows: rows.map(row => ({ ...row, pursued: num(row.pursued) === 1, shortlisted: num(row.shortlisted) === 1 })) };
}

export interface RunRow { id: string; actionId?: string | null; status: string; createdAt: string; completedAt?: string | null }
/**
 * Collection runs that could have saved a notice after `since`: started after it, finished after it, or still
 * going. When the host listed only its newest runs (`truncated`) and all of them are after `since`, or there are
 * more than MAX_RUN_IDS, the window starts at the oldest run included and `from` says so.
 */
export function runsSince(runs: RunRow[], since: number, truncated = false) {
  const at = (value?: string | null) => value ? Date.parse(value) : NaN;
  const sorted = [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const relevant = sorted.filter(run => COLLECT_ACTIONS.includes(run.actionId ?? '') && (at(run.createdAt) >= since || !run.completedAt || at(run.completedAt) >= since));
  const included = relevant.slice(0, MAX_RUN_IDS);
  const oldestListed = sorted.length ? at(sorted.at(-1)!.createdAt) : NaN;
  let from = since;
  if (truncated && oldestListed > since) from = oldestListed;
  if (relevant.length > included.length) from = Math.max(from, at(included.at(-1)!.createdAt));
  return { ids: included.map(run => run.id), from, narrowed: from !== since };
}

/**
 * Notices first saved by the given runs: their `record_history` rows (keyed by sourceKey) all belong to these runs.
 * A notice already saved by any earlier run is not new, however much it changed. `total` includes closed notices;
 * the list and its counts by source hold the open ones, soonest closing first (`only` narrows the list to one source).
 */
export async function readNewSince(source: string, runIds: string[], asOf: number, only = '', limit = 8) {
  if (!runIds.length) return { total: 0, openBySource: [] as { sourceId: string; count: number }[], rows: [] as any[], openTotal: 0 };
  const ids = runIds.slice(0, MAX_RUN_IDS), marks = ids.map(() => '?').join(','), key = r.field('sourceKey');
  const fresh = and({ sql: `${r.kind}='opportunity' AND ${key} IN (SELECT record_id FROM record_history WHERE run_id IN (${marks})) AND ${key} NOT IN (SELECT record_id FROM record_history WHERE run_id NOT IN (${marks}))`, parameters: [...ids, ...ids] }, sourceSql(source));
  const open = and(fresh, openSql(asOf, '', { crossSource: 'exclude', source }));
  const listed = and(open, sourceSql(only));
  const [[all], bySource, rows] = await Promise.all([
    sql(`SELECT count(*) AS count FROM records WHERE ${fresh.sql}`, fresh.parameters),
    sql(`SELECT ${r.source} AS sourceId, count(*) AS count FROM records WHERE ${open.sql} GROUP BY sourceId ORDER BY count DESC, sourceId`, open.parameters),
    sql(`SELECT id, ${r.title} AS title, ${r.buyer} AS buyer, ${r.closing} AS closing, ${r.source} AS sourceId, ${r.field('type')} AS type FROM records WHERE ${listed.sql} ORDER BY coalesce(${r.closing},'9999'), id LIMIT ${Math.max(1, Math.min(100, Math.round(limit)))}`, listed.parameters),
  ]);
  const counts = bySource.map(row => ({ sourceId: String(row.sourceId), count: num(row.count) }));
  return { total: num(all?.count), openBySource: counts, rows, openTotal: counts.reduce((sum, row) => sum + (!only || row.sourceId === only ? row.count : 0), 0) };
}

export const ACTIVE_STAGES = ACTIVE_PURSUIT_STAGES;
/** Active pursuits not updated for `days`, longest-quiet first. An unreadable `updatedAt` is listed, not hidden. */
export function quietPursuits(pursuits: Pursuit[], now: number, source = '', days = QUIET_DAYS) {
  const cutoff = now - days * 86_400_000;
  return pursuits.filter(item => ACTIVE_STAGES.includes(item.stage) && (!source || item.sourceId === source))
    .map(item => ({ ...item, idleDays: Number.isFinite(Date.parse(item.updatedAt)) ? Math.floor((now - Date.parse(item.updatedAt)) / 86_400_000) : null }))
    .filter(item => item.idleDays === null || Date.parse(item.updatedAt) < cutoff)
    .sort((a, b) => (b.idleDays ?? Infinity) - (a.idleDays ?? Infinity));
}

export const LAST_VISIT_KEY = 'bc-bid-monitor:home:last-visit';
/** A visit ends after this long without the page being seen; the next page load starts a new one. */
export const VISIT_GAP_MS = 30 * 60_000;
/** The window for "new since your last visit": the stored time, or the last 24 hours on a first visit. */
export function visitWindow(stored: string | null, now: number): { since: number; first: boolean } {
  const value = stored === null ? NaN : Number(stored);
  return Number.isFinite(value) && value > 0 && value <= now ? { since: value, first: false } : { since: now - 86_400_000, first: true };
}

/** What is stored under LAST_VISIT_KEY: when this visit's window starts and when the page was last seen. */
export interface VisitMarker { since: number; seen: number; first: boolean }
/**
 * The last-visit rule. A visit is a stretch of time with the page seen at least every VISIT_GAP_MS (30 minutes); the
 * page records "seen" on load and every minute while it is visible. "New since your last visit" counts from the end
 * of the previous visit: a reload, a reopened tab or a return within 30 minutes keeps the same window; coming back
 * after a longer gap starts a new visit whose window starts when the previous one was last seen. "Mark as seen"
 * starts the window now. Nothing stored (or unreadable) is a first visit: the last 24 hours. Older plugin versions
 * stored a bare timestamp of the last load; that is read as a visit last seen then.
 */
export function nextVisit(stored: string | null, now: number, gap = VISIT_GAP_MS): VisitMarker {
  let previous: { since: number; seen: number; first?: boolean } | null = null;
  if (stored !== null) {
    try {
      const value = JSON.parse(stored);
      if (typeof value === 'number') previous = { since: value, seen: value };
      else if (value && Number.isFinite(value.since) && Number.isFinite(value.seen)) previous = { since: value.since, seen: value.seen, first: value.first === true };
    } catch { previous = null; }
  }
  if (!previous || !(previous.seen > 0) || previous.seen > now || previous.since > now) { const first = visitWindow(null, now); return { since: first.since, seen: now, first: true }; }
  if (now - previous.seen <= gap) return { since: previous.since, seen: now, first: previous.first === true };
  return { since: previous.seen, seen: now, first: false };
}
/** The marker after the page was seen again during the same visit. */
export const visitSeen = (marker: VisitMarker, now: number): VisitMarker => ({ ...marker, seen: Math.max(marker.seen, now) });

/**
 * Which collection-only parts Home shows. "New since your last visit" counts collection runs and the alert line reports
 * the alert schedule, so a host that does not collect (a published review copy) shows neither.
 */
export function todayLayout(caps: { collection: boolean }) {
  return { newSince: caps.collection, alerts: caps.collection } as const;
}
