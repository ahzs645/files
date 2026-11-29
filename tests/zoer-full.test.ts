import { describe, it, expect } from 'vitest';
import { FULL_SLICE_LIMITS, ITEM_ATTEMPTS, fullScrapeSlice } from '../zoer/src/full-scrape';
import { FULL_KEY, FULL_QUEUE_KEY, FULL_SCOPE, DONE_LOG_LIMIT, MAX_OPPORTUNITIES, compactEvidence, newPass, outstanding, validateState, applyDetailSaved, freshSinceFor, type PassState } from '../zoer/src/full-pass';
import { saveCatalogDocument } from '../zoer/src/catalog';
import { needsDetail } from '../zoer/src/detail-policy';
import { reconciliationSummary } from '../zoer/src/listing-reconciliation';
import { LISTING_URL } from '../zoer/src/scrape';
import { browserCheck, detailPage, fakeClock, grid, idOf, largeDetailPage, memoryCatalog, plainSite, rateLimited, runFull, type Site } from './fixtures/full-scrape-harness';

const state = (db: ReturnType<typeof memoryCatalog>) => validateState(db.entries.get(FULL_KEY), db.entries.get(FULL_QUEUE_KEY));
const detailIds = (captures: { url: string }[]) => captures.filter(c => c.url !== LISTING_URL).map(c => idOf(c.url));

describe('full current public crawl as resumable slices', () => {
  it('walks beyond the initial pager, saves every listing and detail once, then completes', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, plainSite(9, 2));
    expect(run.output).toMatchObject({ totalPages: 9, listingCount: 18, detailCount: 18, freshDetails: 0, failed: 0, limited: false, scope: FULL_SCOPE, artifactId: 'catalog:run-1' });
    expect(run.steps.length).toBeGreaterThan(1);
    expect(new Set(detailIds(run.captures)).size).toBe(18);
    expect(detailIds(run.captures)).toHaveLength(18);
    expect(state(db).pass).toMatchObject({ complete: true, phase: 'complete', status: 'complete', remaining: 0, failures: [] });
    expect(db.entries.get('run:run-1').document).toMatchObject({ version: 1, kind: 'scrape', listingCount: 18, detailsCompleted: 18, remaining: 0, complete: true });
    const opportunities = [...db.records.values()].filter(row => row.kind === 'opportunity');
    expect(opportunities).toHaveLength(18);
    expect(opportunities.every(row => row.data.detailFields.length && row.data.detailCaptureVersion === 3)).toBe(true);
  });

  it('bounds each slice by capture count', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, plainSite(3, 10));
    expect(run.output).toMatchObject({ listingCount: 30, detailCount: 30 });
    expect(Math.max(...run.steps.map(step => step.captures))).toBeLessThanOrEqual(FULL_SLICE_LIMITS.maxCaptures);
  });

  it('bounds each slice by time before deadlineAt: spacing, one capture and the save reserve must fit', async () => {
    const db = memoryCatalog();
    // 100 s captures in a 5-minute step: the second capture would end too close to the deadline.
    const run = await runFull(db, plainSite(2, 2), { captureMs: 100_000, stepTimeoutMs: 300_000 });
    expect(run.output).toMatchObject({ listingCount: 4, detailCount: 4 });
    for (const step of run.steps) {
      expect(step.endedAt).toBeLessThanOrEqual(step.deadline);
      const inStep = run.captures.filter(c => c.step === step.step);
      // Every capture after the first one in a slice left room for the reserves.
      for (const capture of inStep.slice(1)) expect(capture.finishedAt + FULL_SLICE_LIMITS.saveReserveMs + FULL_SLICE_LIMITS.hostMarginMs).toBeLessThanOrEqual(step.deadline);
    }
    expect(Math.max(...run.steps.map(step => step.captures))).toBeLessThanOrEqual(2);
  });

  it('bounds each slice by bytes written to Zoer', async () => {
    const db = memoryCatalog();
    const budget = 60_000;
    const run = await runFull(db, plainSite(4, 5), { limits: { outputBudgetBytes: budget, detailBytesEstimate: 1, listingBytesEstimate: 1 } });
    expect(run.output).toMatchObject({ listingCount: 20, detailCount: 20 });
    // A slice may finish the item it started when it crossed the budget: one fixture item here is well under 30 KB.
    for (const step of run.steps) expect(step.bytes).toBeLessThanOrEqual(budget + 30_000);
    const continued = run.steps.filter(step => step.kind === 'continue');
    expect(continued.length).toBeGreaterThan(1);
    expect(continued.every(step => step.captures < FULL_SLICE_LIMITS.maxCaptures && step.bytes > budget - 30_000)).toBe(true);
  });

  it('keeps BC Bid request spacing across slices: a new worker does not reset the clock', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, plainSite(3, 6), { delaySeconds: 30 });
    expect(new Set(run.captures.map(c => c.step)).size).toBeGreaterThan(1);
    for (let i = 1; i < run.captures.length; i++) expect(run.captures[i].startedAt - run.captures[i - 1].finishedAt).toBeGreaterThanOrEqual(30_000);
    // A slice that ends asks Zoer to start the next one when the next capture is allowed.
    const continued = run.steps.filter(step => step.kind === 'continue');
    expect(continued.every(step => step.envelope.waitMs > 0 && step.envelope.waitMs <= 30_000)).toBe(true);
  });

  it('keeps the host checkpoint a small cursor and never writes the work list with a detail', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, plainSite(5, 15));
    expect(run.output).toMatchObject({ listingCount: 75, detailCount: 75 });
    for (const step of run.steps) if (step.envelope.checkpoint) expect(Buffer.byteLength(JSON.stringify(step.envelope.checkpoint))).toBeLessThan(400);
    // Detail commits (one opportunity record) write only the small header; the queue is written by listing pages, folds and failures.
    const detailCommits = db.commits.filter(commit => commit.records === 1 && commit.entries[FULL_KEY]);
    expect(detailCommits.length).toBe(75);
    expect(detailCommits.every(commit => commit.entries[FULL_QUEUE_KEY] === undefined && commit.entries[FULL_KEY] < 2_000)).toBe(true);
    expect(db.commits.filter(commit => commit.entries[FULL_QUEUE_KEY] !== undefined).length).toBeLessThanOrEqual(5 + run.steps.length + 2);
  });
});

describe('crash and resume', () => {
  it('a worker killed after a save but before it answered resumes from the catalog with nothing lost or repeated', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    const site = plainSite(2, 4);
    // Die right after the 3rd detail commits (saves: 2 listing pages, then details).
    const first = await runFull(db, site, { clock, killAfterSave: (doc, saves) => doc.kind === 'detail' && saves === 5 });
    expect(first.killed).toBe(true);
    const savedBefore = state(db).pass.detailsCompleted;
    expect(savedBefore).toBe(3);
    // Zoer restarts the same step with the last checkpoint it received (stale: before those details).
    clock.advance(60_000);
    const second = await runFull(db, site, { clock, checkpoint: first.checkpoint });
    expect(second.output).toMatchObject({ listingCount: 8, detailCount: 8 });
    const fetched = [...detailIds(first.captures), ...detailIds(second.captures)];
    expect(fetched).toHaveLength(8);
    expect(new Set(fetched).size).toBe(8);
    expect(second.captures.every(c => c.url !== LISTING_URL)).toBe(true);
  });

  it('a kill after a listing page commit does not read that page twice', async () => {
    const db = memoryCatalog();
    const site = plainSite(3, 2);
    const first = await runFull(db, site, { killAfterSave: (doc, saves) => doc.kind === 'listing' && saves === 2 });
    expect(first.killed).toBe(true);
    const second = await runFull(db, site, { checkpoint: first.checkpoint });
    const pages = [...first.captures, ...second.captures].filter(c => c.url === LISTING_URL).map(c => c.pageNumber);
    expect(pages).toEqual([1, 2, 3]);
    expect(second.output).toMatchObject({ listingCount: 6, detailCount: 6, totalPages: 3 });
  });

  it('pauses for a Zoer update with its cursor and continues', async () => {
    const db = memoryCatalog();
    let pause = false;
    const site: Site = (url, number, at) => { if (url !== LISTING_URL && idOf(url) === '300003') pause = true; return plainSite(2, 2)(url, number, at); };
    const first = await runFull(db, site, { paused: () => pause });
    expect(first.paused).toMatchObject({ paused: true, checkpoint: { v: 3, passId: 'run-1', phase: 'detail' } });
    pause = false;
    const second = await runFull(db, site, { checkpoint: first.checkpoint });
    expect(second.output).toMatchObject({ listingCount: 4, detailCount: 4 });
    expect(new Set([...detailIds(first.captures), ...detailIds(second.captures)]).size).toBe(4);
  });

  it('a cancelled run records that it stopped, and keeps its progress for the next run', async () => {
    const db = memoryCatalog();
    await runFull(db, plainSite(1, 2), { maxSlices: 1, limits: { maxCaptures: 2 } }).catch(() => undefined);
    const host = db.host;
    const out: any = await fullScrapeSlice(host, async () => { throw new Error('no capture while cancelling'); }, doc => saveCatalogDocument(host, doc, 'run-1'), { scope: FULL_SCOPE }, 'run-1',
      { step: 2, checkpoint: null, attempt: 0, cancelling: true, deadlineAt: new Date(Date.now() + 600_000).toISOString() });
    expect(out.resumable).toBe('done');
    expect(state(db).pass).toMatchObject({ status: 'stopped', complete: false });
  });
});

describe('failure policy', () => {
  it('waits out a rate limit without spending the notice\'s attempts', async () => {
    const db = memoryCatalog();
    let limited = 0;
    const site: Site = (url, number, at) => {
      if (url !== LISTING_URL && idOf(url) === '300002' && limited++ < 2) throw rateLimited(120_000);
      return plainSite(1, 3)(url, number, at);
    };
    const run = await runFull(db, site);
    const waits = run.steps.filter(step => step.envelope.waitMs === 120_000);
    expect(waits).toHaveLength(2);
    expect(waits.every(step => step.kind === 'continue' && step.envelope.checkpoint.rateLimitedSince)).toBe(true);
    expect(run.output).toMatchObject({ detailCount: 3, failed: 0 });
    expect(run.steps.some(step => step.kind === 'retry')).toBe(false);
  });

  it('stops for a person at a browser check (needs-user, no retry loop), then continues when resumed', async () => {
    const db = memoryCatalog();
    let checks = 0;
    const site: Site = (url, number, at) => url !== LISTING_URL && idOf(url) === '300002' && checks++ === 0 ? browserCheck() : plainSite(1, 3)(url, number, at);
    const stopped = await runFull(db, site);
    expect(stopped.needsUser).toMatchObject({ resumable: 'needs-user', reason: expect.stringMatching(/browser check/), checkpoint: { v: 3 } });
    expect(stopped.steps.filter(step => step.kind === 'retry')).toHaveLength(0);
    expect(state(db).pass).toMatchObject({ status: 'waiting', error: expect.stringMatching(/browser check/), failures: [] });
    const resumed = await runFull(db, site, { checkpoint: stopped.checkpoint });
    expect(resumed.output).toMatchObject({ detailCount: 3, failed: 0 });
    expect(state(db).pass).toMatchObject({ status: 'complete' });
    expect(state(db).pass.error).toBeUndefined();
  });

  it('asks a person to clear a search filter left on the Opportunities page', async () => {
    const db = memoryCatalog();
    const filtered: Site = () => ({ ...grid(1, [300001], { last: 1 }), html: `<div class="iv-filter-summary"><span class="tag-label">Organization :</span><ul><li class="tag-value"><span class="tag-text">Ministry of Health</span></li></ul></div>` + grid(1, [300001], { last: 1 }).html });
    const run = await runFull(db, filtered);
    expect(run.needsUser.reason).toMatch(/still has a search filter \(Organization: Ministry of Health\)/);
    expect([...db.records.values()].filter(row => row.kind === 'opportunity')).toHaveLength(0);
  });

  it('parks a poison notice after three attempts in different slices and finishes the rest', async () => {
    const db = memoryCatalog();
    const site: Site = (url, number, at) => url !== LISTING_URL && idOf(url) === '300002' ? { ...detailPage(url, at), html: '<html><body>Loading…</body></html>' } : plainSite(1, 4)(url, number, at);
    const run = await runFull(db, site);
    expect(run.output).toMatchObject({ listingCount: 4, detailCount: 3, failed: 1 });
    const poison = run.captures.filter(c => c.url.endsWith('/300002'));
    expect(poison).toHaveLength(ITEM_ATTEMPTS);
    expect(new Set(poison.map(c => c.step)).size).toBe(ITEM_ATTEMPTS);
    expect(state(db).pass.failures).toEqual([{ sourceKey: '300002', attempts: 3, parked: true, message: 'Opportunity details are not loaded yet.' }]);
    expect(db.entries.get('run:run-1').document.failures).toHaveLength(1);
  });

  it('stops the run when five different notices fail in a row', async () => {
    const db = memoryCatalog();
    const site: Site = (url, number, at) => url !== LISTING_URL ? { ...detailPage(url, at), html: '<html><body>nothing here</body></html>' } : plainSite(1, 8)(url, number, at);
    await expect(runFull(db, site)).rejects.toThrow(/5 different BC Bid detail pages failed in a row/);
    expect(state(db).pass).toMatchObject({ status: 'failed', complete: false, error: expect.stringMatching(/in a row/) });
    expect(state(db).pass.failures).toHaveLength(5);
  });

  it('a notice page that timed out: continue after a pause when the slice saved work, retry (host backoff) when it saved nothing', async () => {
    const timeoutOnce = (target: string) => { let timeouts = 0; return ((url, number, at) => {
      if (url !== LISTING_URL && idOf(url) === target && timeouts++ < 1) throw new Error('Native browser goto failed (400). [timeout; TimeoutError]');
      return plainSite(1, 2)(url, number, at);
    }) as Site; };
    // The listing page was saved in the same slice: that is progress, so the slice continues after 60 s.
    const progressed = await runFull(memoryCatalog(), timeoutOnce('300001'));
    expect(progressed.steps.filter(step => step.kind === 'retry')).toHaveLength(0);
    expect(progressed.steps[0]).toMatchObject({ kind: 'continue', envelope: { waitMs: 60_000, progress: { message: expect.stringMatching(/timeout.*trying again shortly/) } } });
    expect(progressed.output).toMatchObject({ detailCount: 2, failed: 0 });
    // One capture per slice: the slice that only timed out saved nothing, so it reports retry.
    const idle = await runFull(memoryCatalog(), timeoutOnce('300001'), { limits: { maxCaptures: 1 } });
    expect(idle.steps.filter(step => step.kind === 'retry').map(step => step.envelope.error.code)).toEqual(['bcbid_navigation']);
    expect(idle.output).toMatchObject({ detailCount: 2, failed: 0 });
  });

  it('a navigation that was cancelled is a failed attempt, not a cancelled run', async () => {
    let once = 0;
    const run = await runFull(memoryCatalog(), (url, number, at) => {
      if (url !== LISTING_URL && once++ === 0) throw new Error('page.goto: Navigation cancelled by a newer navigation');
      return plainSite(1, 2)(url, number, at);
    });
    expect(run.output).toMatchObject({ detailCount: 2, failed: 0 });
  });
});

describe('listing reconciliation and drift', () => {
  // The 2026-10-19 audit: 724 displayed, 724 rows read, process 164592 at the end of page 45 and the start of page 46.
  const unique = Array.from({ length: 723 }, (_, i) => 163918 + i);
  const appearances = [...unique.slice(0, 675), 164592, ...unique.slice(675)];
  const pages = Array.from({ length: 49 }, (_, i) => appearances.slice(i * 15, i * 15 + 15));
  const audit: Site = (url, number, at) => url === LISTING_URL ? grid(number!, pages[number! - 1], { last: 49, total: '724 Record(s)', at }) : detailPage(url, at);

  it('keeps a repeated identity and reports 723 distinct of 724 displayed as short', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, audit);
    expect(run.output).toMatchObject({ totalPages: 49, listingCount: 723, detailCount: 723 });
    expect(run.output.reconciliation).toMatchObject({ status: 'short', difference: -1, identityRule: 'bc-bid-process-id',
      sourceReportedTotal: { value: 724, label: '724 Record(s)', kind: 'exact' }, rawRowsCaptured: 724, uniqueIdentitiesCaptured: 723, pagesCaptured: 49,
      duplicateAppearances: [{ sourceKey: '164592', appearances: [{ page: 45, row: 15 }, { page: 46, row: 1 }] }] });
    expect(reconciliationSummary(run.output.reconciliation)).toMatch(/^Listing count short: BC Bid reported 724; 723 distinct opportunities were captured. \(724 rows read, 1 repeated\)$/);
  }, 60_000);

  it('records rows that shifted between pages as repeats and reports a changed total as unknown, without failing', async () => {
    const db = memoryCatalog();
    // While paging, a new notice was inserted at the top: page 2 now starts with page 1's last row.
    const site: Site = (url, number, at) => url !== LISTING_URL ? detailPage(url, at)
      : number === 1 ? grid(1, [400001, 400002, 400003], { last: 2, total: '6 Record(s)', at })
      : grid(2, [400003, 400004, 400005], { last: 2, total: '7 Record(s)', at });
    const run = await runFull(db, site);
    expect(run.output).toMatchObject({ listingCount: 5, detailCount: 5 });
    expect(run.output.reconciliation).toMatchObject({ status: 'unknown', rawRowsCaptured: 6, uniqueIdentitiesCaptured: 5,
      duplicateAppearances: [{ sourceKey: '400003', appearances: [{ page: 1, row: 3 }, { page: 2, row: 1 }] }] });
    expect(run.output.reconciliation.reason).toMatch(/total changed from "6 Record\(s\)" to "7 Record\(s\)"/);
  });

  it('rechecks a page whose pager advanced before its rows, ignoring countdown changes', async () => {
    const db = memoryCatalog();
    const calls: number[] = [];
    const site: Site = (url, number, at) => {
      if (url !== LISTING_URL) return detailPage(url, at);
      calls.push(number!);
      if (number === 2 && calls.filter(n => n === 2).length === 1) return grid(2, [300001, 300002], { last: 2, total: '4 Record(s)', endsIn: '34 days 23 hours', at });
      return grid(number!, number === 1 ? [300001, 300002] : [300003, 300004], { last: 2, total: '4 Record(s)', at });
    };
    const run = await runFull(db, site);
    expect(calls).toEqual([1, 2, 2]);
    expect(run.output.reconciliation).toMatchObject({ status: 'complete', rawRowsCaptured: 4, duplicateAppearances: [] });
  });

  it('retries a page whose rows never updated without saving it', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, (_, number, at) => grid(number!, [300001, 300002], { last: 3, endsIn: `${number} days`, at }), { maxConsecutive: 1 });
    expect(run.retriesExhausted).toMatchObject({ resumable: 'retry', error: { code: 'bcbid_listing_stale', message: expect.stringMatching(/Page 2 was not saved/) } });
    expect(state(db).pass).toMatchObject({ currentPage: 1, phase: 'listing' });
    expect(db.records.has('opportunity:300001')).toBe(true);
  });

  it('stops without claiming completeness when pagination repeats a whole page', async () => {
    const db = memoryCatalog();
    // Page 3 shows page 1's rows again (not a stale grid: page 2 differed).
    await expect(runFull(db, (url, number, at) => url === LISTING_URL ? grid(number!, number === 2 ? [300003, 300004] : [300001, 300002], { last: 9, at }) : detailPage(url, at)))
      .rejects.toThrow('Listing pagination repeated an already captured page.');
    expect(state(db).pass).toMatchObject({ complete: false, status: 'failed', currentPage: 2 });
  });

  it('matches an exact total as complete and treats "More than" as a lower bound', async () => {
    const crawl = async (total: string) => (await runFull(memoryCatalog(), plainSite(1, 3, 200001, { total }))).output.reconciliation;
    expect(await crawl('3 Record(s)')).toMatchObject({ status: 'complete', difference: 0 });
    expect(await crawl('More than <strong>2</strong> Record(s)')).toMatchObject({ status: 'unknown', difference: null, sourceReportedTotal: { value: 2, kind: 'lower-bound' } });
    expect(await crawl('More than 150 Record(s)')).toMatchObject({ status: 'short', sourceReportedTotal: { value: 150, kind: 'lower-bound' } });
    expect(await crawl('')).toMatchObject({ status: 'unknown', sourceReportedTotal: { kind: 'unavailable' } });
  });
});

describe('daily runs', () => {
  it('a detail saved by this crawl compares unchanged against the same listing row (freshness can apply)', async () => {
    const db = memoryCatalog();
    await runFull(db, plainSite(1, 1));
    const saved = db.records.get('opportunity:300001').data;
    const row = (await import('../zoer/src/capture')).parseCapture(grid(1, [300001], { last: 1 }), 'listing').document.records![0];
    expect(needsDetail(saved, row)).toBeNull();
  });

  it('a new run after an unfinished one re-reads the listing and fetches only the details still pending', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    let breakAll = false;
    const closing: Record<string, string> = {};
    const site: Site = (url, number, at) => url === LISTING_URL
      ? grid(number!, Array.from({ length: 5 }, (_, i) => 300001 + (number! - 1) * 5 + i), { last: 2, at, closing: id => closing[id] ?? 'Apr 15, 2026' })
      : breakAll ? { ...detailPage(url, at), html: '<html></html>' } : detailPage(url, at);
    // Run A: lists 10, saves 4 details, then BC Bid breaks and the run stops.
    let details = 0;
    const a = await runFull(db, (url, number, at) => { if (url !== LISTING_URL && ++details > 4) breakAll = true; return site(url, number, at); }, { runId: 'run-a', clock }).catch(error => error);
    expect(a).toBeInstanceOf(Error);
    const doneByA = [...db.records.values()].filter(row => row.kind === 'opportunity' && row.data.detailFields?.length).map(row => row.data.sourceKey);
    expect(doneByA).toHaveLength(4);
    breakAll = false;
    clock.advance(3 * 3_600_000);
    // One notice A already saved changed its closing date: it is fetched again.
    closing[doneByA[0]] = 'Apr 22, 2026';
    const b = await runFull(db, site, { runId: 'run-b', clock });
    expect(b.captures.filter(c => c.url === LISTING_URL).map(c => c.pageNumber)).toEqual([1, 2]);
    const fetchedByB = detailIds(b.captures);
    expect(fetchedByB.filter(id => doneByA.includes(id))).toEqual([doneByA[0]]);
    expect(fetchedByB).toHaveLength(7);
    expect(b.output).toMatchObject({ listingCount: 10, detailCount: 10, freshDetails: 3, failed: 0 });
    expect(state(db).pass).toMatchObject({ passId: 'run-b', complete: true });
  });

  it('a new run after a finished one fetches every detail again; an old unfinished run older than a day lends nothing', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    await runFull(db, plainSite(1, 3), { runId: 'run-a', clock });
    clock.advance(24 * 3_600_000);
    const b = await runFull(db, plainSite(1, 3), { runId: 'run-b', clock });
    expect(b.output).toMatchObject({ detailCount: 3, freshDetails: 0 });
    expect(detailIds(b.captures)).toHaveLength(3);
    const unfinished = { scope: FULL_SCOPE, complete: false, startedAt: '2026-11-01T00:00:00Z' };
    const now = Date.parse('2026-11-30T08:00:00Z');
    expect(freshSinceFor(unfinished, now)).toBe('2026-11-29T08:00:00.000Z');
    expect(freshSinceFor({ ...unfinished, startedAt: '2026-11-30T05:00:00Z' }, now)).toBe('2026-11-30T05:00:00.000Z');
    expect(freshSinceFor({ ...unfinished, complete: true }, now)).toBe('2026-11-30T08:00:00.000Z');
  });

  it('continues after an unfinished pre-0.48 checkpoint, keeping the details that run saved', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    await runFull(db, plainSite(1, 4), { runId: 'old', clock });
    // What 0.47 left behind: the expanded checkpoint, unfinished, started 2 hours ago.
    db.entries.set(FULL_KEY, { version: 1, kind: 'scrape', scope: FULL_SCOPE, complete: false, phase: 'detail', startedAt: new Date(clock.now() - 2 * 3_600_000).toISOString(),
      knownKeys: ['300001', '300002', '300003', '300004'], pending: [{ sourceKey: '300004', processId: '300004', detailUrl: 'https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/300004' }] });
    db.entries.delete(FULL_QUEUE_KEY);
    db.records.get('opportunity:300004').data.detailNeedsRefresh = true;
    clock.advance(60_000);
    const run = await runFull(db, plainSite(1, 4), { runId: 'new', clock });
    expect(detailIds(run.captures)).toEqual(['300004']);
    expect(run.output).toMatchObject({ detailCount: 4, freshDetails: 3 });
  });

  it('a detail saved by another capture (scrape.details) during the pass marks it done in the header only', async () => {
    const db = memoryCatalog();
    const first = await runFull(db, plainSite(1, 3), { limits: { maxCaptures: 1 }, maxSlices: 1 }).catch(() => undefined);
    expect(first).toBeUndefined();
    const commits = db.commits.length;
    await saveCatalogDocument(db.host, { ...(await import('../zoer/src/capture')).parseCapture(detailPage('https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/300002'), 'detail').document, scope: 'bcbid-missing-details', detailCaptureVersion: 3 }, 'details-run');
    expect(db.commits.slice(commits)).toHaveLength(1);
    expect(db.commits.at(-1)!.entries[FULL_QUEUE_KEY]).toBeUndefined();
    expect(state(db).pass).toMatchObject({ done: ['300002'], remaining: 2, detailsCompleted: 1 });
    const run = await runFull(db, plainSite(1, 3));
    expect(detailIds(run.captures)).toEqual(['300001', '300003']);
  });
});

describe('size bounds', () => {
  it('a 3,000-notice pass: the queue stays under 64 KiB, the per-detail header stays small, the host cursor tiny', () => {
    const ids = Array.from({ length: MAX_OPPORTUNITIES }, (_, i) => String(9_000_000 + i));
    const base: PassState = newPass('run-x', '2026-11-30T08:00:00.000Z', '2026-11-30T08:00:00.000Z');
    // 200 pages of 15 rows + 300 repeated appearances (the maximum), every row pending, 25 failing notices.
    const pageRows = Array.from({ length: 200 }, (_, i) => i < 199 ? 16 : 3000 + 300 - 199 * 16);
    const duplicates = Array.from({ length: 300 }, (_, i) => ({ sourceKey: ids[i], appearances: [{ page: 1, row: 1 }, { page: 1, row: 1 }] }));
    const listing = { sourceReportedTotal: { value: 3300, label: '3,300 Record(s)', kind: 'exact' as const }, totalChangedTo: null, pageRows, duplicateAppearances: duplicates, lastPageFingerprint: '0123456789abcdef' };
    const pass = { ...base.pass, phase: 'detail' as const, currentPage: 200, totalPages: 200, listingCount: 3000, remaining: 2975, done: [] as string[], listing: compactEvidence(listing),
      failures: ids.slice(0, 25).map(id => ({ sourceKey: id, attempts: 3, parked: true as const, message: 'x'.repeat(160) })) };
    const queue = { ...base.queue, ids, pending: ids.map((_, i) => i).slice(25) };
    // The positions above are not a real layout; size is what is measured here.
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
    expect(size(queue)).toBeLessThan(64 * 1024);
    expect(size({ ...pass, done: ids.slice(25, 25 + DONE_LOG_LIMIT) })).toBeLessThan(24 * 1024);
    expect(size({ v: 3, passId: 'run-x', phase: 'detail', page: 200, done: 2999, remaining: 1, lastCaptureFinishedAt: '2026-11-30T08:00:00.000Z', rateLimitedSince: '2026-11-30T08:00:00.000Z' })).toBeLessThan(400);
  });

  it('the done log folds into the queue after DONE_LOG_LIMIT details', () => {
    let current: PassState = newPass('run-x', '2026-11-30T08:00:00.000Z', '2026-11-30T08:00:00.000Z');
    const ids = Array.from({ length: DONE_LOG_LIMIT + 5 }, (_, i) => String(500000 + i));
    current = validateState({ ...current.pass, phase: 'detail', currentPage: 1, totalPages: 1, listingCount: ids.length, remaining: ids.length,
      listing: compactEvidence({ sourceReportedTotal: null, totalChangedTo: null, pageRows: [ids.length], duplicateAppearances: [], lastPageFingerprint: null }) }, { ...current.queue, ids, pending: ids.map((_, i) => i) });
    let rewrites = 0;
    for (const id of ids) {
      const next = applyDetailSaved(current, id, undefined, '2026-11-30T09:00:00.000Z')!;
      if (next.queueChanged) rewrites++;
      current = next.state;
    }
    expect(rewrites).toBe(1);
    expect(current.pass).toMatchObject({ remaining: 0, detailsCompleted: ids.length, done: ids.slice(DONE_LOG_LIMIT) });
    expect(outstanding(current)).toEqual([]);
  });
});

describe('end to end', () => {
  it('about 800 notices across many steps: every step stays far under the output limit', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, plainSite(54, 15, 600001, { total: '810 Record(s)' }));
    expect(run.output).toMatchObject({ listingCount: 810, detailCount: 810, totalPages: 54, failed: 0, reconciliation: { status: 'complete' } });
    expect(run.steps.length).toBeGreaterThan(55);
    const largest = Math.max(...run.steps.map(step => step.bytes));
    expect(largest).toBeLessThan(FULL_SLICE_LIMITS.outputBudgetBytes);
    // Run-wide bytes, for the record: the old single process sent all of this (plus a 60–110 KB checkpoint per detail) in one go.
    const total = run.steps.reduce((sum, step) => sum + step.bytes, 0);
    expect(total / 810).toBeLessThan(64 * 1024);
    expect(new Set(detailIds(run.captures)).size).toBe(810);
  }, 120_000);
});

// Reproductions from the 2026-11-29 review of 28e62eb (S1–S4, N1, N3). The harness fails a step that runs past its
// deadline or writes more than 32 MiB, as Zoer does.
describe('review regressions', () => {
  const navTimeout = () => new Error('Native browser goto failed (400). [timeout; TimeoutError]');
  /** Every `every`-th notice capture times out once; each notice succeeds on its next attempt. */
  const flaky = (pages: number, every: number): Site => {
    const failedOnce = new Set<string>();
    let detailCaptures = 0;
    return (url, n, at) => {
      if (url !== LISTING_URL && ++detailCaptures % every === 0 && !failedOnce.has(idOf(url))) { failedOnce.add(idOf(url)); throw navTimeout(); }
      return plainSite(pages, 15)(url, n, at);
    };
  };

  it('S1: a timeout in a slice that saved details does not use up the host\'s consecutive retries', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, flaky(20, 10), { maxConsecutive: 8 });
    expect(run.output).toMatchObject({ listingCount: 300, detailCount: 300, failed: 0 });
    expect(run.steps.filter(step => step.kind === 'retry')).toHaveLength(0);
  }, 60_000);

  it('S2: notices that time out once and then succeed never stop the run as "more than 25 failed"', async () => {
    const db = memoryCatalog();
    const run = await runFull(db, flaky(54, 20), { maxConsecutive: 8 });
    expect(run.output).toMatchObject({ listingCount: 810, detailCount: 810, failed: 0 });
    expect(state(db).pass.failures).toEqual([]);
  }, 120_000);

  it('S2: only notices that used up their attempts count towards the 25-failure stop', async () => {
    const db = memoryCatalog();
    // 26 notices whose page always times out (a connection failure: no failure streak). Each is parked after three
    // attempts in different slices; the 26th parked stops the run.
    const broken = (id: string) => (Number(id) - 300001) % 2 === 0 && Number(id) < 300053;
    const site: Site = (url, n, at) => { if (url !== LISTING_URL && broken(idOf(url))) throw navTimeout(); return plainSite(4, 15)(url, n, at); };
    await expect(runFull(db, site)).rejects.toThrow(/More than 25 BC Bid detail pages still failed after 3 attempts/);
    expect(state(db).pass.failures.filter(row => row.parked)).toHaveLength(26);
  }, 60_000);

  it('S3: re-reading a stale listing grid never runs a step past its deadline', async () => {
    const db = memoryCatalog();
    const calls = new Map<number, number>();
    const ids = (p: number) => [300001 + (p - 1) * 2, 300002 + (p - 1) * 2];
    const site: Site = (url, n, at) => {
      if (url !== LISTING_URL) return detailPage(url, at);
      const seen = (calls.get(n!) ?? 0) + 1; calls.set(n!, seen);
      // Page 6 shows page 5's rows on its first two reads (the grid has not updated yet), then its own.
      return grid(n!, n === 6 && seen <= 2 ? ids(5) : ids(n!), { last: 8, at });
    };
    const run = await runFull(db, site, { captureMs: 100_000, stepTimeoutMs: 900_000 });
    expect(run.output).toMatchObject({ listingCount: 16, detailCount: 16 });
    expect(run.steps.every(step => step.endedAt <= step.deadline)).toBe(true);
  });

  it('S4: a saved capture time ahead of this worker\'s clock waits one delay at most', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    await runFull(db, plainSite(3, 10), { clock, maxSlices: 1 }).catch(() => undefined);
    const header = db.entries.get(FULL_KEY);
    db.entries.set(FULL_KEY, { ...header, lastCaptureFinishedAt: new Date(clock.now() + 20 * 60_000).toISOString() });
    const started = clock.now();
    const run = await runFull(db, plainSite(3, 10), { clock });
    expect(run.captures[0].startedAt - started).toBeLessThanOrEqual(30_000);
    expect(run.steps.every(step => step.endedAt <= step.deadline && (step.envelope.waitMs ?? 0) <= 30_000)).toBe(true);
    expect(run.output).toMatchObject({ detailCount: 30 });
  });

  it('N1: a run whose progress was replaced just before it finished stops instead of looping', async () => {
    const db = memoryCatalog();
    // Die right after the last detail commits, before the pass is marked complete.
    const first = await runFull(db, plainSite(1, 2), { killAfterSave: (doc, saves) => doc.kind === 'detail' && saves === 3 });
    expect(first.killed).toBe(true);
    let reads = 0;
    const replaced = { ...db, host: async (method: string, input: any) => {
      // After the slice has read its own pass, another run's pass takes its place.
      if (method === 'catalog.workspace' && ++reads === 2) db.entries.set(FULL_KEY, { ...db.entries.get(FULL_KEY), passId: 'other-run', runId: 'other-run' }),
        db.entries.set(FULL_QUEUE_KEY, { ...db.entries.get(FULL_QUEUE_KEY), passId: 'other-run' });
      return db.host(method, input);
    } };
    await expect(runFull(replaced as any, plainSite(1, 2), { checkpoint: first.checkpoint, maxSlices: 3 })).rejects.toThrow(/Another full collection replaced/);
  });

  it('N3: a new run keeps BC Bid\'s spacing from the previous run\'s last capture', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    const a = await runFull(db, plainSite(1, 2), { runId: 'run-a', clock });
    const b = await runFull(db, plainSite(1, 2), { runId: 'run-b', clock });
    expect(b.captures[0].startedAt - a.captures.at(-1)!.finishedAt).toBeGreaterThanOrEqual(30_000);
  });

  it('810 notices over a catalog that already holds full-size records: per-step output stays bounded', async () => {
    const db = memoryCatalog(), clock = fakeClock();
    const site: Site = (url, n, at) => url === LISTING_URL ? plainSite(54, 15, 600001)(url, n, at) : largeDetailPage(url, at, 12_000);
    await runFull(db, site, { runId: 'yesterday', clock });
    const sizes = [...db.records.values()].filter(row => row.kind === 'opportunity').map(row => JSON.stringify(row.data).length);
    expect(Math.min(...sizes)).toBeGreaterThan(12_000);
    clock.advance(24 * 3_600_000);
    // Today's run: listing commits now merge each saved full record (record + history row), as on live.
    const run = await runFull(db, site, { runId: 'today', clock });
    expect(run.output).toMatchObject({ listingCount: 810, detailCount: 810, freshDetails: 0 });
    const largest = Math.max(...run.steps.map(step => step.bytes));
    expect(largest).toBeGreaterThan(1_000_000);
    expect(largest).toBeLessThan(FULL_SLICE_LIMITS.outputBudgetBytes + 2 * 1024 * 1024);
    // A listing page now writes about 820 KB, so the byte budget (not the capture count) ends some listing slices.
    expect(run.steps.some(step => step.kind === 'continue' && step.captures < FULL_SLICE_LIMITS.maxCaptures && step.bytes > FULL_SLICE_LIMITS.outputBudgetBytes - 2 * 1024 * 1024)).toBe(true);
    // The whole run writes about 90 MB: more than one 64 MiB worker could, which is why the old single process died.
    expect(run.steps.reduce((sum, step) => sum + step.bytes, 0)).toBeGreaterThan(64 * 1024 * 1024);

  }, 180_000);
});
