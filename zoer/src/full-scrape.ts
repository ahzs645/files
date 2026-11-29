import { createHash } from 'node:crypto';
import { parseCapture, type PageCapture } from './capture';
import { LISTING_URL } from './scrape';
import { activeTargetFilters, reportedListingTotal } from './targeted-scrape';
import { DETAIL_CAPTURE_VERSION } from './detail-policy';
import { isBudgetError, transientFailure } from './connectors/errors';
import { isPauseError, paused, ZoerPausedError } from './pause';
import { readFullState } from './catalog';
import type { ResumableRequest } from './collection-run';
import { MAX_REPEATED_APPEARANCES, firstPositions, repeatedAppearances, sourceTotal, type Position } from './listing-reconciliation';
import {
  FULL_SCOPE, MAX_LISTING_PAGES, MAX_OPPORTUNITIES, PassMovedError, applyDetailFailure, compactEvidence, detailUrlFor, expandEvidence, fold, freshSinceFor,
  newPass, outstanding, parkedCount, passEntries, passReconciliation, passRunEntry, type FullPass, type PassState,
} from './full-pass';
export { FULL_SCOPE } from './full-pass';

/**
 * `scrape.full` as a Zoer resumable action (host service S1). Each slice is a fresh worker that reads a bounded part
 * of BC Bid's current public listing and its notice pages, then returns `continue`, `done`, `retry` or `needs-user`.
 *
 * Progress lives in the catalog (`checkpoint:full` + `checkpoint:full:queue`, see `full-pass.ts`), committed with the
 * records; the host checkpoint is a small {@link FullCursor}. A slice always starts from the catalog, so a worker killed
 * after a save but before it answered repeats nothing and loses nothing.
 *
 * A slice stops starting work at whichever comes first: {@link FULL_SLICE_LIMITS}`.maxCaptures` captures, too little time
 * before `deadlineAt` for the request spacing plus one capture plus a save, or `outputBudgetBytes` written to Zoer.
 */
export const FULL_SLICE_LIMITS = {
  /** BC Bid captures (listing pages, rechecks, notice pages) one slice starts at most: about 10–12 minutes at 30 s spacing. */
  maxCaptures: 15,
  /**
   * Bytes this worker may have written to Zoer (stdout: host calls and the answer) before it starts no more work.
   * Zoer kills a worker above 64 MiB; the manifest's per-step `maxOutputBytes` is 32 MiB. A detail save writes about
   * 30–60 KB (record + its run-history row + the small progress header) and a listing page about 400 KB, so 15 captures
   * stay near 1–6 MiB; 12 MiB leaves room for unusually large notices while a single outsized item still fits under 32 MiB.
   */
  outputBudgetBytes: 12 * 1024 * 1024,
  /** Output of one item before this slice measured one. */
  detailBytesEstimate: 1024 * 1024,
  listingBytesEstimate: 1024 * 1024,
  /** One capture (a notice with every public tab, or a listing page with rechecks) before this slice measured one. */
  captureEstimateMs: 90_000,
  /** Committing one save and answering Zoer after the last capture. */
  saveReserveMs: 30_000,
  /** Answering Zoer and network latency. Zoer does not cut a browser capture off at `deadlineAt`; a step that overruns it fails the run. */
  hostMarginMs: 15_000,
};
/** Attempts on one notice page (each in a different slice) before it is parked for the next daily run. */
export const ITEM_ATTEMPTS = 3;
/** Total time BC Bid may keep asking Zoer to wait within one run before the run stops. */
export const MAX_RATE_LIMIT_WAIT_MS = 6 * 3_600_000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
/** Wait before the next slice when a slice that already saved work stops on a temporary failure. */
const TRANSIENT_CONTINUE_MS = 60_000;
const MAX_WAIT_MS = 3_600_000;
/** Re-reads of a page whose pager advanced before its rows, before the slice retries it. */
const STALE_PAGE_RECHECKS = 2;

/** The resumable host checkpoint: where this run is. The catalog entries are authoritative. */
export interface FullCursor { v: 3; passId: string; phase: FullPass['phase']; page: number; done: number; remaining: number; lastCaptureFinishedAt?: string; rateLimitedSince?: string }
export type FullCapture = (url: string, pageNumber?: number) => Promise<PageCapture>;
type Host = (method: string, input: any) => Promise<any>;
export interface FullSliceOptions {
  delaySeconds?: number; paused?: () => boolean;
  /** Bytes the worker has written to Zoer so far in this process. */
  bytesWritten?: () => number;
  now?: () => number; sleep?: (ms: number) => Promise<void>;
  limits?: Partial<typeof FULL_SLICE_LIMITS>;
}

/** Ordered row identities only: a ticking "ends in" countdown or capture time must not make an old page look new. */
export const listingFingerprint = (records: { sourceKey: string }[]) => createHash('sha256').update(records.map(row => row.sourceKey).join('|')).digest('hex').slice(0, 16);

/** A person has to act in the browser first (browser check, manual control, a search filter left on). */
class NeedsUser extends Error {}
/** Worth reading again later in the run (host backoff), without counting against any notice. */
class SliceRetry extends Error { constructor(readonly code: string, message: string, readonly retryAfterMs?: number) { super(message); } }
/** Stops the run; saved progress stays for the next run. */
class StopRun extends Error {}
/** Ends the slice early without saving (the step deadline is too close); the next slice repeats this item. */
class SliceYield extends Error {}
const NEEDS_USER = /browser check|browser verification|verification required|captcha|manual (?:control|mode|takeover)|under manual|taken over|browser (?:is )?(?:unavailable|not available)|select a saved zoer browser|allow agents to use it/i;
const NAVIGATION = /^Native browser (?:goto|waitFor|connect) failed \(\d+\)|timed? ?out|TimeoutError/i;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

type Failure =
  | { kind: 'pause' } | { kind: 'budget' } | { kind: 'yield' } | { kind: 'fatal' } | { kind: 'item'; message: string }
  | { kind: 'rate-limit'; waitMs: number; message: string }
  | { kind: 'needs-user'; reason: string }
  | { kind: 'retry'; code: string; message: string; retryAfterMs?: number };
function classify(error: unknown): Failure {
  if (isPauseError(error)) return { kind: 'pause' };
  const message = messageOf(error), transient = transientFailure(error);
  if (transient?.code === 'crawl_rate_limited' || transient?.code === 'crawl_wait') {
    return { kind: 'rate-limit', message: transient.message, waitMs: Math.min(MAX_WAIT_MS, Math.max(5_000, transient.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS)) };
  }
  if (error instanceof SliceYield) return { kind: 'yield' };
  if (error instanceof StopRun || (error as any)?.code === 'cancelled' || /\b(?:run|action|step) (?:was )?cancell?ed\b|cancell?ed by (?:the )?user/i.test(message)) return { kind: 'fatal' };
  if (error instanceof NeedsUser || NEEDS_USER.test(message)) return { kind: 'needs-user', reason: message.slice(0, 500) };
  if (isBudgetError(error)) return { kind: 'budget' };
  if (error instanceof SliceRetry) return { kind: 'retry', code: error.code, message, ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}) };
  if (error instanceof PassMovedError || /changed concurrently|Catalog changed/i.test(message)) return { kind: 'retry', code: 'full_progress_moved', message };
  if (/invalid.?ticket/i.test(message)) return { kind: 'retry', code: 'bcbid_ticket', message };
  if (transient) return { kind: 'retry', code: transient.code, message: transient.message, ...(transient.retryAfterMs !== undefined ? { retryAfterMs: transient.retryAfterMs } : {}) };
  if (NAVIGATION.test(message)) return { kind: 'retry', code: 'bcbid_navigation', message };
  return { kind: 'item', message };
}

function readCursor(value: any): FullCursor | null {
  return value?.v === 3 && typeof value.passId === 'string' ? value as FullCursor : null;
}
const later = (...values: (string | undefined)[]) => {
  const times = values.map(value => Date.parse(value ?? '')).filter(Number.isFinite);
  return times.length ? Math.max(...times) : undefined;
};

/**
 * Commits a change to the header (and the queue when it changed) on top of the latest committed state: the catalog
 * revision is read first and the commit is refused if anything moved since, so a concurrent detail save is never lost.
 */
async function updateState(host: Host, runId: string, change: (latest: PassState | null, raw: unknown) => { state: PassState; queueChanged: boolean } | null, now: () => string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const head = await host('catalog.read', { ids: [] });
    if (!head.primary) throw new StopRun('Open BC Bid to complete its database migration before scraping.');
    const raw = await host('catalog.workspace', { keys: ['checkpoint:full'] });
    const next = change(await readFullState(host), raw.entries.find((entry: any) => entry.key === 'checkpoint:full')?.value);
    if (!next) return null;
    const committed = await host('catalog.commit', { revision: head.revision, entries: [...passEntries(next.state, next.queueChanged), passRunEntry(next.state, runId, now())] });
    if (!committed.conflict) return next.state;
  }
  throw new SliceRetry('full_progress_moved', 'Full collection progress changed concurrently; the collection continues from the saved point.');
}

/** The final output: the shape the dashboard, schedules and the manifest's outputSchema use. */
function fullOutput(state: PassState, runId: string) {
  const { pass } = state;
  return { artifactId: 'catalog:' + runId, listingCount: pass.listingCount, detailCount: pass.detailsCompleted, freshDetails: pass.freshDetails, failed: parkedCount(pass),
    pageCount: pass.currentPage + pass.detailsCompleted - pass.freshDetails, scope: FULL_SCOPE, limited: false as const, totalPages: pass.totalPages ?? pass.currentPage,
    reconciliation: passReconciliation(state) };
}

export async function fullScrapeSlice(host: Host, capture: FullCapture, save: (doc: any) => Promise<string>, input: any, runId: string, resumable: ResumableRequest, options: FullSliceOptions = {}) {
  if (!input || typeof input !== 'object' || input.scope !== FULL_SCOPE || Object.keys(input).some(key => key !== 'scope')) throw new Error('Choose the complete current public opportunities scope.');
  const limits = { ...FULL_SLICE_LIMITS, ...options.limits };
  const clock = options.now ?? Date.now, iso = (at = clock()) => new Date(at).toISOString();
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const delayMs = (options.delaySeconds ?? 30) * 1000, bytes = options.bytesWritten ?? (() => 0);
  const deadline = Date.parse(resumable.deadlineAt);
  const cursorIn = readCursor(resumable.checkpoint);
  const update = (change: Parameters<typeof updateState>[2]) => updateState(host, runId, change, () => iso());
  const own = (latest: PassState | null): latest is PassState => latest?.pass.passId === runId;

  let state = await readFullState(host);
  if (resumable.cancelling) {
    // Stopped by the person: the pass stays unfinished, so the next run continues its outstanding details.
    const stopped = await update(latest => own(latest) && !latest.pass.complete
      ? { state: { ...latest, pass: { ...latest.pass, status: 'stopped', capturedAt: iso(), error: undefined } }, queueChanged: false } : null);
    const final = stopped ?? (own(state) ? state : null);
    return { resumable: 'done' as const, output: final ? fullOutput(final, runId) : { status: 'cancelled' } };
  }
  if (!own(state)) {
    if (cursorIn?.passId === runId) throw new Error('Another full collection replaced this run’s saved progress. This run stops; the newer run continues from it.');
    // First slice of this run: start a pass. An unfinished earlier pass lends its fresh details (freshSinceFor).
    state = await update((latest, raw) => own(latest) ? { state: latest, queueChanged: false }
      : { state: newPass(runId, iso(), freshSinceFor(latest?.pass ?? raw, clock()), latest?.pass.lastCaptureFinishedAt), queueChanged: true });
  }
  let current = state!;

  let lastFinished = later(current.pass.lastCaptureFinishedAt, cursorIn?.lastCaptureFinishedAt);
  let rateLimitedSince = cursorIn?.rateLimitedSince;
  let captures = 0, saves = 0, maxCaptureMs = 0, maxDetailBytes = 0, maxListingBytes = 0;
  const attempted = new Set<string>();
  // Never more than one full delay: a saved time ahead of this worker's clock (another pod's skew) must not stall the step.
  const pacingWait = () => lastFinished === undefined ? 0 : Math.min(delayMs, Math.max(0, lastFinished + delayMs - clock()));
  /** One more paced capture and a save still fit before the step deadline. */
  const fits = () => clock() + pacingWait() + Math.max(maxCaptureMs, limits.captureEstimateMs) + limits.saveReserveMs + limits.hostMarginMs <= deadline;
  const cursor = (): FullCursor => ({ v: 3, passId: current.pass.passId, phase: current.pass.phase, page: current.pass.currentPage, done: current.pass.detailsCompleted,
    remaining: current.pass.remaining, ...(lastFinished !== undefined ? { lastCaptureFinishedAt: iso(lastFinished) } : {}), ...(rateLimitedSince ? { rateLimitedSince } : {}) });
  const progress = (note?: string) => {
    const { pass } = current, tail = note ? ` · ${note}` : '';
    if (pass.phase === 'listing') return { phase: 'Listing pages', done: pass.currentPage, unit: 'steps' as const,
      message: `${pass.currentPage.toLocaleString('en-CA')} listing pages read · ${pass.listingCount.toLocaleString('en-CA')} opportunities${tail}`.slice(0, 500) };
    const parked = parkedCount(pass), total = pass.listingCount - parked;
    return { phase: pass.complete ? 'Complete' : 'Opportunity details', done: pass.detailsCompleted, total, unit: 'items' as const,
      message: `${pass.detailsCompleted.toLocaleString('en-CA')} of ${total.toLocaleString('en-CA')} details${pass.freshDetails ? ` (${pass.freshDetails.toLocaleString('en-CA')} already current)` : ''} · ${pass.remaining.toLocaleString('en-CA')} remaining${parked ? ` · ${parked} failed` : ''}${tail}`.slice(0, 500) };
  };
  const reload = async () => {
    const latest = await readFullState(host);
    if (!own(latest)) throw new StopRun('Another full collection replaced this run’s saved progress. This run stops; the newer run continues from it.');
    current = latest;
  };
  /** Keeps BC Bid's spacing from the last capture of this pass, even when it was made by an earlier worker. */
  const pacedCapture = async (url: string, pageNumber?: number) => {
    // Fixed once, so a saved time ahead of this clock still waits one delay at most.
    const until = clock() + pacingWait();
    for (let wait = until - clock(); wait > 0; wait = until - clock()) {
      if (options.paused?.()) throw new ZoerPausedError();
      await sleep(Math.min(1000, wait));
    }
    captures++;
    const started = clock();
    try { return await capture(url, pageNumber); }
    finally { lastFinished = clock(); maxCaptureMs = Math.max(maxCaptureMs, lastFinished - started); }
  };
  /** Time, capture count and output bytes: start another item only if all three still allow it. Each slice does one. */
  const canStart = (kind: 'listing' | 'detail') => {
    if (captures === 0) return true;
    if (captures >= limits.maxCaptures) return false;
    if (!fits()) return false;
    const estimate = kind === 'detail' ? Math.max(maxDetailBytes, limits.detailBytesEstimate) : Math.max(maxListingBytes, limits.listingBytesEstimate);
    return bytes() + estimate <= limits.outputBudgetBytes;
  };

  const listingStep = async () => {
    const before = bytes(), { pass, queue } = current, number = pass.currentPage + 1;
    if (number > MAX_LISTING_PAGES) throw new StopRun('Listing page safety limit reached; crawl remains incomplete.');
    const evidence = expandEvidence(pass.listing);
    let page: PageCapture, records: NonNullable<ReturnType<typeof parseCapture>['document']['records']>, fingerprint: string;
    for (let recheck = 0; ; recheck++) {
      // A re-read of a stale grid is another capture: stop the slice (nothing saved) rather than run past the deadline.
      if (recheck && !fits()) throw new SliceYield();
      page = await pacedCapture(LISTING_URL, number);
      records = parseCapture(page, 'listing').document.records!;
      if (!page.pagination || page.pagination.currentPage !== number) throw new SliceRetry('bcbid_listing_pager', `The listing pager did not show page ${number}. Saved progress is kept; the page is read again.`);
      // BC Bid keeps a search in the browser session; under one, "all pages" would be one buyer's pages.
      const narrowed = activeTargetFilters(page.html);
      if (narrowed.length) throw new NeedsUser(`BC Bid's Opportunities page still has a search filter (${narrowed.map(tag => `${tag.label}: ${tag.values.join(', ')}`).join('; ')}). Press Reset on that page in the Zoer browser, hand control back, then resume the collection.`);
      // The pager can show the new page number while the grid still holds the previous page's rows.
      fingerprint = listingFingerprint(records);
      if (!records.length || fingerprint !== evidence.lastPageFingerprint) break;
      if (recheck === STALE_PAGE_RECHECKS) throw new SliceRetry('bcbid_listing_stale', `Listing page ${number} repeated the rows of page ${number - 1}; the grid had not updated. Page ${number} was not saved; it is read again.`);
    }
    if (!records.length && (number > 1 || page.pagination!.hasNext)) throw new StopRun('An expected listing page was empty.');
    // Every row appearance counts; a repeated identity is recorded with its position, not dropped.
    const known = new Set(queue.ids), firstSeen = firstPositions(evidence, queue.ids);
    const additions: typeof records = [], repeats: { sourceKey: string; at: Position }[] = [];
    records.forEach((row, index) => {
      const at = { page: number, row: index + 1 };
      if (known.has(row.sourceKey) || firstSeen.has(row.sourceKey)) repeats.push({ sourceKey: row.sourceKey, at });
      else { additions.push(row); firstSeen.set(row.sourceKey, at); }
    });
    if (records.length && !additions.length) throw new StopRun('Listing pagination repeated an already captured page.');
    if (known.size + additions.length > MAX_OPPORTUNITIES) throw new StopRun('Opportunity safety limit reached; crawl remains incomplete.');
    if (repeatedAppearances(evidence) + repeats.length > MAX_REPEATED_APPEARANCES) throw new StopRun('The listing repeated too many opportunities across pages; crawl remains incomplete.');
    for (const row of additions) {
      if (!row.detailUrl || !row.processId) throw new StopRun('A listing has no detail address; crawl remains incomplete.');
      if (row.sourceKey !== row.processId || !/^\d{1,10}$/.test(row.processId)) throw new StopRun('A listing has an unsupported opportunity identity; crawl remains incomplete.');
    }
    const total = sourceTotal(reportedListingTotal(page.html));
    if (number === 1) evidence.sourceReportedTotal = total;
    else if (total.label && evidence.sourceReportedTotal?.label && total.label !== evidence.sourceReportedTotal.label) evidence.totalChangedTo = total.label;
    evidence.pageRows.push(records.length);
    evidence.lastPageFingerprint = records.length ? fingerprint : null;
    for (const { sourceKey, at } of repeats) {
      const group = evidence.duplicateAppearances.find(item => item.sourceKey === sourceKey);
      if (group) group.appearances.push(at);
      else evidence.duplicateAppearances.push({ sourceKey, appearances: [firstSeen.get(sourceKey)!, at] });
    }
    await save({ version: 1, kind: 'listing', sourceUrl: page.url, capturedAt: page.capturedAt, currentPage: number, records,
      fullPass: { passId: pass.passId, runId, page: number, additions: additions.map(row => row.sourceKey), listing: compactEvidence(evidence), last: !page.pagination!.hasNext, lastCaptureFinishedAt: iso(lastFinished) } });
    saves++; rateLimitedSince = undefined;
    await reload();
    maxListingBytes = Math.max(maxListingBytes, bytes() - before);
  };

  /** One notice page. Returns false to end the slice (every outstanding notice was already tried in this slice). */
  const detailStep = async () => {
    const id = outstanding(current).find(item => !attempted.has(item));
    if (id === undefined) return false;
    attempted.add(id);
    const before = bytes();
    try {
      const page = await pacedCapture(detailUrlFor(id));
      const doc = parseCapture(page, 'detail').document;
      if (doc.record!.processId !== id) throw new Error('BC Bid returned a different opportunity than requested.');
      // The worker requests BC_BID_DETAIL_TABS for every full-crawl detail.
      await save({ ...doc, sourceKey: id, detailCaptureVersion: DETAIL_CAPTURE_VERSION, fullPass: { passId: current.pass.passId, runId, lastCaptureFinishedAt: iso(lastFinished) } });
      saves++; rateLimitedSince = undefined;
      await reload();
    } catch (error) {
      const failure = classify(error);
      // A notice that failed (or timed out) loses an attempt and moves back; pauses, waits and checks do not count.
      if (failure.kind === 'item' || failure.kind === 'retry' && failure.code !== 'full_progress_moved') {
        let stop: string | null = null;
        const next = await update(latest => {
          if (!own(latest) || !outstanding(latest).includes(id)) return null;
          const result = applyDetailFailure(latest, id, failure.message, { attempts: ITEM_ATTEMPTS, streak: failure.kind === 'item', runId, now: iso(), ...(lastFinished !== undefined ? { lastCaptureFinishedAt: iso(lastFinished) } : {}) });
          stop = result.stop;
          return { state: result.state, queueChanged: true };
        });
        if (next) current = next;
        if (stop) throw new StopRun(stop);
        if (failure.kind === 'item') return true;
      }
      throw error;
    } finally {
      maxDetailBytes = Math.max(maxDetailBytes, bytes() - before);
    }
    return true;
  };

  /** Marks the latest committed pass (never unsaved in-memory progress) as waiting or failed. */
  const markPass = (status: FullPass['status'], error?: string) => update(latest => own(latest) && !latest.pass.complete
    ? { state: { ...latest, pass: { ...latest.pass, status, capturedAt: iso(), ...(error ? { error: error.slice(0, 2000) } : { error: undefined }) } }, queueChanged: false } : null);

  try {
    // Fold the done log into the queue, and clear a waiting/stopped status left by an earlier slice or run.
    if (!current.pass.complete && (current.pass.done.length || current.pass.status !== 'running')) {
      current = (await update(latest => own(latest) ? { state: (({ pass, queue }) => ({ pass: { ...pass, status: 'running', error: undefined } as FullPass, queue }))(fold(latest)), queueChanged: latest.pass.done.length > 0 } : null)) ?? current;
    }
    for (;;) {
      if (current.pass.phase === 'listing') {
        if (!canStart('listing')) break;
        await listingStep();
      } else if (current.pass.phase === 'detail' && current.pass.remaining) {
        if (!canStart('detail') || !await detailStep()) break;
      } else {
        if (!current.pass.complete) {
          const finished = await update(latest => own(latest) ? { state: (({ pass, queue }) => ({ pass: { ...pass, phase: 'complete', complete: true, status: 'complete', completedAt: iso(), capturedAt: iso(), failStreak: [], error: undefined } as FullPass, queue }))(fold(latest)), queueChanged: true } : null);
          // Null: the pass is no longer this run's. reload() stops the run instead of looping here.
          if (!finished) { await reload(); continue; }
          current = finished;
          if (!current.pass.complete) continue;
        }
        return { resumable: 'done' as const, output: fullOutput(current, runId), progress: progress() };
      }
    }
    const waitMs = Math.min(MAX_WAIT_MS, Math.round(pacingWait()));
    return { resumable: 'continue' as const, checkpoint: cursor(), progress: progress(), ...(waitMs > 0 ? { waitMs } : {}) };
  } catch (error) {
    const failure = classify(error);
    switch (failure.kind) {
      case 'pause': return paused(cursor());
      case 'yield':
        // Out of time before saving anything (very slow captures): count it, so it cannot repeat without bound.
        if (!saves) return { resumable: 'retry' as const, checkpoint: cursor(), error: { code: 'bcbid_step_time', message: 'BC Bid pages loaded too slowly to finish a listing page within one step. Saved progress is kept.' } };
        return { resumable: 'continue' as const, checkpoint: cursor(), progress: progress(), ...(pacingWait() > 0 ? { waitMs: Math.round(pacingWait()) } : {}) };
      case 'budget': return { resumable: 'continue' as const, checkpoint: cursor(), progress: progress(), ...(pacingWait() > 0 ? { waitMs: Math.round(pacingWait()) } : {}) };
      case 'rate-limit': {
        rateLimitedSince ??= iso();
        if (clock() - Date.parse(rateLimitedSince) > MAX_RATE_LIMIT_WAIT_MS) {
          const message = `BC Bid kept asking Zoer to wait for more than ${MAX_RATE_LIMIT_WAIT_MS / 3_600_000} hours (${failure.message}). Saved progress is kept; the next full collection continues from it.`;
          await markPass('failed', message).catch(() => undefined);
          throw new Error(message);
        }
        return { resumable: 'continue' as const, checkpoint: cursor(), progress: progress(`BC Bid asked Zoer to wait until ${iso(clock() + failure.waitMs)}`), waitMs: failure.waitMs };
      }
      case 'needs-user':
        await markPass('waiting', failure.reason).catch(() => undefined);
        return { resumable: 'needs-user' as const, checkpoint: cursor(), reason: failure.reason, progress: progress('waiting for you') };
      case 'retry': case 'item': {
        // A listing page that failed in an unrecognised way is read again later, like a temporary failure.
        const error = failure.kind === 'retry' ? { code: failure.code, message: failure.message.slice(0, 2000) } : { code: 'bcbid_listing_failed', message: failure.message.slice(0, 2000) };
        const retryAfterMs = failure.kind === 'retry' ? failure.retryAfterMs : undefined;
        // Zoer counts every `retry` as a consecutive failure and gives up after `maxConsecutive`. A slice that saved
        // work is progress, so it continues after a pause instead; only a slice that saved nothing reports `retry`.
        if (saves) return { resumable: 'continue' as const, checkpoint: cursor(), progress: progress(`${error.message.slice(0, 200)}; trying again shortly`),
          waitMs: Math.min(MAX_WAIT_MS, Math.max(Math.round(pacingWait()), retryAfterMs ?? TRANSIENT_CONTINUE_MS)) };
        return { resumable: 'retry' as const, checkpoint: cursor(), error, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
      }
      default:
        // Report the original failure even if recording it also fails.
        await markPass('failed', messageOf(error)).catch(() => undefined);
        throw error;
    }
  }
}
