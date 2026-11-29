import { needsDetail } from './detail-policy';
import { emptyListingEvidence, reconcileListing, validListingEvidence, type ListingEvidence, type ListingReconciliation } from './listing-reconciliation';

/**
 * Durable state of one pass of `scrape.full` over BC Bid's current public listing, in two catalog workspace entries
 * written in the same `catalog.commit` as the records they describe:
 *
 * - `checkpoint:full` ({@link FullPass}): a small header with counters, phase, status, listing evidence, failures and a
 *   bounded `done` log. Every detail save rewrites only this header (about 1–3 KB), never the work list.
 * - `checkpoint:full:queue` ({@link FullQueue}): the listed identities in listing order (`ids`) and the detail queue
 *   (`pending`, indices into `ids`). Written when a listing page adds identities, when a detail fails, and when the
 *   `done` log is folded in (at most every {@link DONE_LOG_LIMIT} details, and at the start of each slice).
 *
 * A detail is outstanding when its index is in `queue.pending` and its ID is not in `pass.done`. Every listed identity
 * is outstanding, done (counted in `detailsCompleted`) or parked (a `failures` row with `parked`):
 * `detailsCompleted + remaining + parked === listingCount === queue.ids.length`.
 *
 * The resumable host checkpoint is only a small cursor (`FullCursor` in `full-scrape.ts`); when a slice starts, these
 * entries win. Identities are BC Bid process IDs (numeric strings, `sourceKey === processId`).
 * Field names the dashboard reads stay as they were (`phase`, `currentPage`, `totalPages`, `listingCount`,
 * `detailsCompleted`, `failures`, `complete`, `error`, `capturedAt`, `runId`); `remaining` replaces `pending.length`.
 */
export const FULL_KEY = 'checkpoint:full';
export const FULL_QUEUE_KEY = 'checkpoint:full:queue';
export const FULL_SCOPE = 'all-current-public-opportunities';
export const MAX_OPPORTUNITIES = 3000;
export const MAX_LISTING_PAGES = 200;
/** A pass that replaces an unfinished one skips details captured since that pass began, but never older than this. */
export const FRESH_WINDOW_MS = 24 * 3_600_000;
/** More parked details (attempts used up) than this in one pass stops the run (the site or the browser is not working). */
export const MAX_FAILED_DETAILS = 25;
/** A failed notice goes this many places back in the queue, so it is tried again soon (in a later slice), not at the end. */
export const RETRY_DISTANCE = 15;
/** Different notice pages failing one after another before the run stops. */
export const FAIL_STREAK_LIMIT = 5;
/** Saved details recorded in the header before the queue is rewritten without them. */
export const DONE_LOG_LIMIT = 100;
const MESSAGE_CHARS = 160;

export interface PassFailure { sourceKey: string; attempts: number; message: string; parked?: true }
/** Listing evidence with repeats as `[id, page, row, page, row, …]` tuples, as the old compact checkpoint kept them. */
export type CompactEvidence = Omit<ListingEvidence, 'duplicateAppearances'> & { duplicateAppearances: (string | number)[][] };
export interface FullPass {
  version: 3; kind: 'scrape'; scope: typeof FULL_SCOPE; limited: false;
  /** The run that started this pass (one pass per run). */
  passId: string;
  /** The run that last advanced it. */
  runId: string;
  startedAt: string; capturedAt: string; completedAt?: string;
  /** Details captured at or after this time whose listing row did not change are not fetched again. */
  freshSince: string;
  phase: 'listing' | 'detail' | 'complete';
  status: 'running' | 'waiting' | 'stopped' | 'failed' | 'complete';
  currentPage: number; totalPages: number | null;
  listingCount: number;
  /** Listed identities whose detail is current: captured in this pass, or still fresh from an earlier one. */
  detailsCompleted: number;
  /** Of `detailsCompleted`, those not fetched again because they were fresh. */
  freshDetails: number;
  /** Outstanding details. */
  remaining: number;
  /** IDs saved since the queue was last rewritten; still listed in `queue.pending`. */
  done: string[];
  failures: PassFailure[];
  /** Different identities that failed in a row since the last saved detail. */
  failStreak: string[];
  listing: CompactEvidence;
  complete: boolean;
  error?: string;
  /** When the last BC Bid capture of this pass finished, so a fresh worker keeps the request spacing. */
  lastCaptureFinishedAt?: string;
}
export interface FullQueue { version: 3; passId: string; ids: string[]; pending: number[] }
export interface PassState { pass: FullPass; queue: FullQueue }

export const detailUrlFor = (id: string) => `https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/${id}`;
export const shortMessage = (text: string) => text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS - 1)}…` : text;
export const parkedCount = (pass: Pick<FullPass, 'failures'>) => pass.failures.filter(row => row.parked).length;
/** Outstanding identities in queue order. */
export function outstanding(state: PassState) {
  const done = new Set(state.pass.done);
  return state.queue.pending.map(index => state.queue.ids[index]).filter(id => !done.has(id));
}

export const compactEvidence = (listing: ListingEvidence): CompactEvidence => ({ ...listing,
  duplicateAppearances: listing.duplicateAppearances.map(item => [item.sourceKey, ...item.appearances.flatMap(at => [at.page, at.row])]) });
export function expandEvidence(value: any): ListingEvidence {
  if (!value || !Array.isArray(value.duplicateAppearances) || !value.duplicateAppearances.every((item: any) => Array.isArray(item) && item.length % 2 === 1 && item.length >= 5)) throw new Error('Invalid full collection listing evidence.');
  return { ...value, duplicateAppearances: value.duplicateAppearances.map(([sourceKey, ...rest]: any[]) =>
    ({ sourceKey, appearances: Array.from({ length: rest.length / 2 }, (_, i) => ({ page: rest[2 * i], row: rest[2 * i + 1] })) })) };
}

/** `lastCaptureFinishedAt` carries the previous pass's last capture, so a new run keeps BC Bid's spacing too. */
export function newPass(runId: string, now: string, freshSince: string, lastCaptureFinishedAt?: string): PassState {
  return { pass: { version: 3, kind: 'scrape', scope: FULL_SCOPE, limited: false, passId: runId, runId, startedAt: now, capturedAt: now, freshSince,
    phase: 'listing', status: 'running', currentPage: 0, totalPages: null, listingCount: 0, detailsCompleted: 0, freshDetails: 0, remaining: 0, done: [],
    failures: [], failStreak: [], listing: compactEvidence(emptyListingEvidence()), complete: false,
    ...(lastCaptureFinishedAt && time(lastCaptureFinishedAt) ? { lastCaptureFinishedAt } : {}) },
  queue: { version: 3, passId: runId, ids: [], pending: [] } };
}

/**
 * Freshness rule for a new pass. After a finished pass (or none) nothing is fresh except what is captured during this
 * pass. When the previous pass stopped unfinished (failed, cancelled, out of budget), details it, or any capture since
 * it began, already saved are kept: `freshSince` is that pass's own `freshSince` (or start), but never more than 24
 * hours back. A notice whose listing row changed, or that is flagged for a refresh, is always fetched again.
 */
export function freshSinceFor(previous: any, now: number): string {
  const nowIso = new Date(now).toISOString();
  if (!previous || typeof previous !== 'object' || previous.complete === true || previous.scope !== FULL_SCOPE) return nowIso;
  const start = Date.parse(previous.freshSince ?? previous.startedAt ?? '');
  if (!Number.isFinite(start)) return nowIso;
  return new Date(Math.min(now, Math.max(start, now - FRESH_WINDOW_MS))).toISOString();
}

const int = (value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
/** Checks every invariant of the header and the queue together; the catalog entries are trusted only after this. */
export function validateState(pass: any, queue: any): PassState {
  const fail = () => { throw new Error('Saved full collection progress is not readable. Inspect checkpoint:full and checkpoint:full:queue before continuing.'); };
  if (pass?.version !== 3 || pass.kind !== 'scrape' || pass.scope !== FULL_SCOPE || pass.limited !== false) fail();
  if (typeof pass.passId !== 'string' || !pass.passId || typeof pass.runId !== 'string' || !pass.runId || !time(pass.startedAt) || !time(pass.capturedAt) || !time(pass.freshSince)) fail();
  if (!['listing', 'detail', 'complete'].includes(pass.phase) || !['running', 'waiting', 'stopped', 'failed', 'complete'].includes(pass.status)) fail();
  if (!int(pass.currentPage, 0, MAX_LISTING_PAGES) || !(pass.totalPages === null || int(pass.totalPages, 1, MAX_LISTING_PAGES))) fail();
  if (queue?.version !== 3 || queue.passId !== pass.passId) fail();
  const ids = queue.ids, pending = queue.pending, failures = pass.failures, done = pass.done;
  if (!Array.isArray(ids) || ids.length > MAX_OPPORTUNITIES || !ids.every((id: unknown) => typeof id === 'string' && /^\d{1,10}$/.test(id)) || new Set(ids).size !== ids.length) fail();
  if (!Array.isArray(pending) || !pending.every((index: unknown) => int(index, 0, ids.length - 1)) || new Set(pending).size !== pending.length) fail();
  const pendingIds = new Set(pending.map((index: number) => ids[index]));
  if (!Array.isArray(done) || done.length > DONE_LOG_LIMIT || new Set(done).size !== done.length || !done.every((id: unknown) => pendingIds.has(id))) fail();
  if (!Array.isArray(failures) || failures.length > MAX_OPPORTUNITIES || parkedCount({ failures }) > MAX_FAILED_DETAILS + 1 || new Set(failures.map((row: any) => row?.sourceKey)).size !== failures.length ||
    !failures.every((row: any) => ids.includes(row?.sourceKey) && int(row.attempts, 1) && typeof row.message === 'string' && row.message.length <= MESSAGE_CHARS && (row.parked === undefined || row.parked === true))) fail();
  if (failures.some((row: PassFailure) => row.parked && pendingIds.has(row.sourceKey))) fail();
  if (!Array.isArray(pass.failStreak) || pass.failStreak.length > FAIL_STREAK_LIMIT || !pass.failStreak.every((id: unknown) => ids.includes(id))) fail();
  if (pass.listingCount !== ids.length || !int(pass.detailsCompleted) || !int(pass.freshDetails) || pass.freshDetails > pass.detailsCompleted) fail();
  if (pass.remaining !== pending.length - done.length || pass.detailsCompleted + pass.remaining + parkedCount(pass) !== ids.length) fail();
  if (pass.complete !== (pass.phase === 'complete') || (pass.complete && pass.remaining) || (pass.phase === 'listing' && pass.totalPages !== null)) fail();
  if (pass.lastCaptureFinishedAt !== undefined && !time(pass.lastCaptureFinishedAt)) fail();
  if (pass.error !== undefined && typeof pass.error !== 'string') fail();
  let evidence: ListingEvidence | undefined;
  try { evidence = expandEvidence(pass.listing); } catch { fail(); }
  if (!validListingEvidence(evidence, pass.currentPage, ids)) fail();
  return { pass: structuredClone(pass), queue: structuredClone(queue) };
}
export function readState(pass: unknown, queue: unknown): PassState | null { try { return validateState(pass, queue); } catch { return null; } }

export const passReconciliation = (state: PassState): ListingReconciliation =>
  reconcileListing(expandEvidence(state.pass.listing), state.pass.listingCount, state.pass.phase !== 'listing');

/** What `run:<runId>` records for the Runs page and the BC Bid card: counts only, no identity lists. */
export function passSummary(state: PassState) {
  const { pass } = state;
  return { version: 1, kind: 'scrape', scope: FULL_SCOPE, limited: false, phase: pass.phase, status: pass.status, startedAt: pass.startedAt, capturedAt: pass.capturedAt,
    currentPage: pass.currentPage, totalPages: pass.totalPages, listingCount: pass.listingCount, detailsCompleted: pass.detailsCompleted, freshDetails: pass.freshDetails,
    remaining: pass.remaining, failures: pass.failures.map(({ sourceKey, message, parked }) => ({ sourceKey, message, ...(parked ? { parked } : {}) })),
    complete: pass.complete, ...(pass.error ? { error: pass.error } : {}), reconciliation: passReconciliation(state) };
}
export const passRunEntry = (state: PassState, runId: string, createdAt: string) =>
  ({ key: 'run:' + runId, value: { record: { id: runId, runId, createdAt }, document: passSummary(state) } });
/** Workspace entries for a commit: the header always, the queue only when it changed. */
export const passEntries = (state: PassState, queueChanged: boolean) =>
  [{ key: FULL_KEY, value: state.pass }, ...(queueChanged ? [{ key: FULL_QUEUE_KEY, value: state.queue }] : [])];

/** Rewrites the queue without the IDs in the `done` log. */
export function fold(state: PassState): PassState {
  if (!state.pass.done.length) return state;
  const done = new Set(state.pass.done);
  const next = structuredClone(state);
  next.queue.pending = next.queue.pending.filter(index => !done.has(next.queue.ids[index]));
  next.pass.done = [];
  return next;
}

/** Sent with a listing page's `save`: the page's new identities and the evidence after it. */
export interface ListingDelta { passId: string; runId: string; page: number; additions: string[]; listing: CompactEvidence; last: boolean; lastCaptureFinishedAt?: string }
/** Sent with a detail's `save` by the full collection itself. */
export interface DetailMark { passId: string; runId: string; lastCaptureFinishedAt?: string }

/** The saved pass moved (another run took over, or this page was already saved): the slice reloads from the catalog. */
export class PassMovedError extends Error {
  readonly code = 'full_progress_moved';
  constructor() { super('Full collection progress moved while saving; the collection continues from the saved point.'); this.name = 'PassMovedError'; }
}

/**
 * Applies one saved listing page inside the save transaction. `previous` holds the saved records of the page's rows
 * before this merge: a new identity whose saved detail was captured since `freshSince`, with no listing change or
 * outstanding refresh (`needsDetail`), is done already; every other one joins the detail queue.
 */
export function applyListingPage(current: PassState | null, delta: ListingDelta, rows: any[], previous: Map<string, any>, now: string): PassState {
  if (!current || current.pass.passId !== delta.passId || current.pass.phase !== 'listing' || current.pass.currentPage !== delta.page - 1) throw new PassMovedError();
  const next = fold(structuredClone(current));
  const { pass, queue } = next;
  const fresh = Date.parse(pass.freshSince);
  const byKey = new Map(rows.map(row => [row.sourceKey, row]));
  for (const id of delta.additions) {
    if (queue.ids.includes(id)) throw new PassMovedError();
    queue.ids.push(id);
    const old = previous.get('opportunity:' + id), row = byKey.get(id);
    if (old && row && Date.parse(old.sourceCapturedAt ?? '') >= fresh && needsDetail(old, row) === null) { pass.detailsCompleted++; pass.freshDetails++; }
    else queue.pending.push(queue.ids.length - 1);
  }
  pass.listing = delta.listing; pass.currentPage = delta.page; pass.listingCount = queue.ids.length; pass.remaining = queue.pending.length;
  if (delta.last) { pass.totalPages = delta.page; pass.phase = 'detail'; }
  pass.runId = delta.runId; pass.capturedAt = now; pass.status = 'running'; delete pass.error;
  if (delta.lastCaptureFinishedAt) pass.lastCaptureFinishedAt = delta.lastCaptureFinishedAt;
  return validateState(pass, queue);
}

/**
 * A detail of `sourceKey` was saved (by this collection, or by any other BC Bid detail capture such as
 * `scrape.details`): it is logged as done in the header, or unparked. Returns null when nothing changes. The queue is
 * rewritten (`queueChanged`) only when the done log is full.
 */
export function applyDetailSaved(current: PassState | null, sourceKey: string, mark: DetailMark | undefined, now: string): { state: PassState; queueChanged: boolean } | null {
  if (!current || current.pass.complete) return null;
  const { pass, queue } = current;
  const index = queue.ids.indexOf(sourceKey);
  if (index < 0) return null;
  const isOutstanding = queue.pending.includes(index) && !pass.done.includes(sourceKey);
  const failure = pass.failures.find(row => row.sourceKey === sourceKey);
  if (!isOutstanding && !failure?.parked) return null;
  let next = structuredClone(current);
  if (isOutstanding) { next.pass.done.push(sourceKey); next.pass.remaining--; }
  next.pass.failures = next.pass.failures.filter(row => row.sourceKey !== sourceKey);
  next.pass.failStreak = next.pass.failStreak.filter(id => id !== sourceKey);
  next.pass.detailsCompleted++; next.pass.capturedAt = now;
  if (mark?.passId === next.pass.passId) {
    next.pass.runId = mark.runId; next.pass.failStreak = []; next.pass.status = 'running'; delete next.pass.error;
    if (mark.lastCaptureFinishedAt) next.pass.lastCaptureFinishedAt = mark.lastCaptureFinishedAt;
  }
  const queueChanged = next.pass.done.length >= DONE_LOG_LIMIT;
  if (queueChanged) next = fold(next);
  return { state: validateState(next.pass, next.queue), queueChanged };
}

/**
 * A detail failed: one more attempt on that identity, which moves {@link RETRY_DISTANCE} places back, or is parked after
 * `attempts` tries. `streak` (a failure of the notice itself, not of the connection) also counts it towards
 * {@link FAIL_STREAK_LIMIT}. Returns the next state (queue rewritten) and, when the run must stop, why.
 */
export function applyDetailFailure(current: PassState, sourceKey: string, message: string, options: { attempts: number; streak: boolean; runId: string; now: string; lastCaptureFinishedAt?: string }) {
  const next = fold(structuredClone(current));
  const { pass, queue } = next;
  const index = queue.ids.indexOf(sourceKey), position = queue.pending.indexOf(index);
  if (index < 0 || position < 0) return { state: next, stop: null as string | null };
  let row = pass.failures.find(item => item.sourceKey === sourceKey);
  if (!row) { row = { sourceKey, attempts: 0, message: '' }; pass.failures.push(row); }
  row.attempts++; row.message = shortMessage(message);
  queue.pending.splice(position, 1);
  if (row.attempts >= options.attempts) { row.parked = true; pass.remaining--; }
  else queue.pending.splice(Math.min(position + RETRY_DISTANCE, queue.pending.length), 0, index);
  if (options.streak && !pass.failStreak.includes(sourceKey)) pass.failStreak = [...pass.failStreak, sourceKey].slice(-FAIL_STREAK_LIMIT);
  pass.runId = options.runId; pass.capturedAt = options.now;
  if (options.lastCaptureFinishedAt) pass.lastCaptureFinishedAt = options.lastCaptureFinishedAt;
  const stop = pass.failStreak.length >= FAIL_STREAK_LIMIT
    ? `${FAIL_STREAK_LIMIT} different BC Bid detail pages failed in a row (last: ${shortMessage(message)}). Saved progress is kept; the next full collection continues from it.`
    : parkedCount(pass) > MAX_FAILED_DETAILS
      ? `More than ${MAX_FAILED_DETAILS} BC Bid detail pages still failed after ${options.attempts} attempts in this collection (last: ${shortMessage(message)}). Saved progress is kept; the next full collection continues from it.`
      : null;
  if (stop) { pass.status = 'failed'; pass.error = stop; }
  return { state: validateState(pass, queue), stop };
}
