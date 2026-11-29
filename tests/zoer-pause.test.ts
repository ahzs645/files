import { describe, it, expect } from 'vitest';
import { FULL_KEY, FULL_QUEUE_KEY, validateState } from '../zoer/src/full-pass';
import { browserCheck as browserCheckPage, memoryCatalog, plainSite, runFull, type Site } from './fixtures/full-scrape-harness';
import { scrapeAwardRanges, newAwardRanges } from '../zoer/src/award-ranges';
import { createHostChannel, isPauseError, ZoerPausedError, PAUSE_CODE } from '../zoer/src/pause';
import { buildModel, queryModel } from '../zoer/dashboard/model';
import { LISTING_URL } from '../zoer/src/scrape';
import { AWARDS_URL } from '../zoer/src/award-history';

const pausedByHost = () => new ZoerPausedError('Paused for Zoer update');

describe('full scrape pause for Zoer update (resumable slices)', () => {
  const state = (db: ReturnType<typeof memoryCatalog>) => validateState(db.entries.get(FULL_KEY), db.entries.get(FULL_QUEUE_KEY));
  const details = (captures: { url: string }[]) => captures.filter(c => c.url !== LISTING_URL).map(c => c.url.split('/').at(-1));

  it('stops at a ZOER_PAUSED capture, keeps the saved details and returns its cursor', async () => {
    const db = memoryCatalog();
    let count = 0;
    const site: Site = (url, number, at) => { if (url !== LISTING_URL && ++count === 3) throw pausedByHost(); return plainSite(2, 2)(url, number, at); };
    const result = await runFull(db, site, { runId: 'run-1' });
    expect(result.paused).toMatchObject({ paused: true, checkpoint: { v: 3, passId: 'run-1', phase: 'detail', page: 2, done: 2, remaining: 2 } });
    expect(state(db).pass).toMatchObject({ runId: 'run-1', complete: false, phase: 'detail', currentPage: 2, detailsCompleted: 2, failures: [] });
    expect(state(db).pass.error).toBeUndefined();
  });

  it('pauses mid-listing without losing the captured pages', async () => {
    const db = memoryCatalog();
    const site: Site = (url, number, at) => { if (number === 2 && !resumed) throw Object.assign(new Error('Zoer is draining.'), { code: PAUSE_CODE }); return plainSite(3, 2)(url, number, at); };
    let resumed = false;
    const first = await runFull(db, site);
    expect(first.paused).toMatchObject({ checkpoint: { phase: 'listing', page: 1, remaining: 2 } });
    resumed = true;
    const second = await runFull(db, site, { checkpoint: first.checkpoint });
    expect(second.captures.filter(c => c.url === LISTING_URL).map(c => c.pageNumber)).toEqual([2, 3]);
    expect(second.output).toMatchObject({ listingCount: 6, detailCount: 6, totalPages: 3 });
  });

  it('continues from the catalog when Zoer resumes the step with a null or stale checkpoint', async () => {
    const db = memoryCatalog();
    let count = 0;
    const site: Site = (url, number, at) => { if (url !== LISTING_URL && ++count === 2) throw pausedByHost(); return plainSite(2, 2)(url, number, at); };
    const first = await runFull(db, site);
    // A hard stop loses the host checkpoint: the same run starts its next slice with null.
    const second = await runFull(db, plainSite(2, 2), { checkpoint: null });
    expect(second.captures.every(c => c.url !== LISTING_URL)).toBe(true);
    // 300002's capture was refused by the pause, so it is the first one fetched again; 300001 is not.
    expect(details(first.captures)).toEqual(['300001', '300002']);
    expect(details(second.captures)).toEqual(['300002', '300003', '300004']);
    expect(second.output).toMatchObject({ detailCount: 4, listingCount: 4 });
    expect(state(db).pass).toMatchObject({ complete: true, remaining: 0 });
  });

  it('a new run continues the unfinished run\'s outstanding details (it re-reads the listing, keeps fresh details)', async () => {
    const db = memoryCatalog();
    let count = 0;
    await runFull(db, (url, number, at) => { if (url !== LISTING_URL && ++count === 2) throw pausedByHost(); return plainSite(2, 2)(url, number, at); }, { runId: 'old-run' });
    const fresh = await runFull(db, plainSite(2, 2), { runId: 'new-run' });
    expect(fresh.captures.filter(c => c.url === LISTING_URL).map(c => c.pageNumber)).toEqual([1, 2]);
    expect(details(fresh.captures)).toHaveLength(3);
    expect(fresh.output).toMatchObject({ listingCount: 4, detailCount: 4, freshDetails: 1, totalPages: 2 });
    expect(state(db).pass).toMatchObject({ passId: 'new-run', runId: 'new-run', complete: true });
  });

  it('parks for the person at a browser check, then continues the same run', async () => {
    const db = memoryCatalog();
    let count = 0;
    const site: Site = (url, number, at) => url !== LISTING_URL && ++count === 2 ? browserCheckPage() : plainSite(2, 2)(url, number, at);
    const result = await runFull(db, site, { onNeedsUser: () => true });
    expect(result.steps.some(step => step.kind === 'needs-user')).toBe(true);
    expect(result.output).toMatchObject({ detailCount: 4 });
  });
});

describe('worker host channel', () => {
  it.each([
    ['a pause field on the host response', false],
    ['a standalone pause line', true],
  ])('honours %s and refuses new browser work while catalog saves continue', async (_, standalone) => {
    const inbox: any[] = [], sent: any[] = [];
    const channel = createHostChannel(async () => inbox.shift(), value => {
      sent.push(value);
      const call = value as any;
      // Zoer requests a pause while a capture is in flight; that capture still completes.
      const pause = call.method === 'browser.capture-url' ? { reason: 'maintenance', graceSeconds: 60, drainId: 'd1' } : undefined;
      if (pause && standalone) inbox.push({ type: 'pause', ...pause });
      inbox.push({ protocolVersion: '1', kind: 'host-response', requestId: call.requestId, ok: true, result: call.method, ...(pause && !standalone ? { pause } : {}) });
    });
    expect(await channel.request('browser.capture-url', {})).toMatchObject({ ok: true, result: 'browser.capture-url' });
    expect(channel.pauseRequested()).toBe(true);
    await expect(channel.request('browser.capture-url', {})).rejects.toThrow(ZoerPausedError);
    await expect(channel.request('network.fetch', {})).rejects.toThrow(ZoerPausedError);
    expect(await channel.request('catalog.commit', {})).toMatchObject({ ok: true });
    expect(sent.map(call => call.method)).toEqual(['browser.capture-url', 'catalog.commit']);
  });
  it('turns a ZOER_PAUSED host error into a pause, never a failure', () => {
    const channel = createHostChannel(async () => null, () => undefined);
    expect(isPauseError(channel.failure({ ok: false, error: { code: 'ZOER_PAUSED', message: 'Paused for Zoer update' } }))).toBe(true);
    expect(isPauseError(channel.failure({ ok: false, error: { code: 'host_error', message: 'Paused for Zoer update' } }))).toBe(true);
    expect(isPauseError(channel.failure({ ok: false, error: { code: 'browser_failed', message: 'Browser unavailable' } }))).toBe(false);
  });
});

describe('award history pause for Zoer update', () => {
  const AWARDS = AWARDS_URL;
  const page = (number: number, hasNext: boolean, date: string) => ({ url: AWARDS, title: 'Awards', capturedAt: '2026-09-06T00:00:00Z',
    html: `<table id="body_x_grid_grd"><thead><tr>${['Opportunity ID', 'Opportunity Description', 'Successful Supplier', 'Award Date', 'Contract Value'].map(h => `<th>${h}</th>`).join('')}</tr></thead><tbody><tr><td>${date}-${number}</td><td>Award ${number}</td><td>Supplier</td><td>${date}</td><td>1.00</td></tr></tbody></table>`,
    pagination: { currentPage: number, hasNext, visiblePages: [1, 2] } });
  it('returns the last saved range checkpoint and resumes only the unfinished range', async () => {
    const start = newAwardRanges('2024-01-01', '2025-12-31', new Date('2025-06-01T00:00:00Z'));
    const saved: any[] = [];
    const save = async (doc: any) => { saved.push(structuredClone(doc)); return 'a'; };
    let calls = 0;
    const first: any = await scrapeAwardRanges(async request => {
      if (++calls === 2) throw pausedByHost();
      return page(request.page, false, request.range.from);
    }, save, start);
    expect(first).toMatchObject({ paused: true, checkpoint: { complete: false, active: 1 } });
    expect(first.checkpoint).toEqual(saved.at(-1).checkpoint);
    const ranges: string[] = [];
    const result: any = await scrapeAwardRanges(async request => { ranges.push(request.range.from); return page(request.page, false, request.range.from); }, save, first.checkpoint);
    expect(ranges).toEqual(['2024-01-01']);
    expect(result).toMatchObject({ complete: true, count: 2 });
  });
});

describe('dashboard shows a paused run as paused for update', () => {
  const doc = { record: { id: 'c', runId: 'r1', createdAt: '2026-10-01T00:05:00Z' }, document: { version: 1, kind: 'scrape', scope: 'all-current-public-opportunities', phase: 'detail', currentPage: 3, totalPages: 3, listingCount: 6, detailsCompleted: 2, pending: Array(4).fill({}), knownKeys: ['1', '2', '3', '4', '5', '6'], error: 'old error' } };
  it.each([
    { status: 'waiting_for_event', queueReason: null },
    { status: 'waiting_for_event', queueReason: 'Paused for update' },
    { status: 'pending', queueReason: 'Paused for Zoer update' },
  ])('$status / $queueReason', run => {
    const model = buildModel({ runs: [{ id: 'r1', actionId: 'scrape.full', createdAt: '2026-10-01T00:00:00Z', error: null, ...run }], artifacts: [] }, [doc]);
    expect(model.runs[0]).toMatchObject({ status: 'running', paused: true, errorCode: null, errorMessage: null, progress: { phase: 'paused' } });
    expect(model.runs[0].progress.message).toMatch(/^Paused for update\..*no action needed/);
    expect(model.runs[0].progress.message).toContain('4 remaining');
    // Still active: no duplicate start or manual Continue while Zoer resumes it.
    expect(queryModel(model, 'scrapeRuns.active')?._id).toBe('r1');
  });
  it('reads remaining from a version-3 run summary and shows a parked run as waiting for you', () => {
    const summary = { record: { id: 'c', runId: 'r1', createdAt: '2026-10-01T00:05:00Z' }, document: { version: 1, kind: 'scrape', scope: 'all-current-public-opportunities', phase: 'detail', currentPage: 3, totalPages: 3, listingCount: 6, detailsCompleted: 2, remaining: 4, failures: [] } };
    const model = buildModel({ runs: [{ id: 'r1', actionId: 'scrape.full', status: 'waiting_for_user', statusReason: 'BC Bid requires a browser check. Complete it manually in the Zoer browser.', createdAt: '2026-10-01T00:00:00Z' }], artifacts: [] }, [summary]);
    expect(model.runs[0]).toMatchObject({ status: 'running', waitingForUser: true, browserCheck: true });
    expect(model.runs[0].progress.message).toMatch(/browser check.*4 remaining\.$/);
    expect(queryModel(model, 'scrapeRuns.active')?._id).toBe('r1');
  });
  it('does not mark ordinary running or interrupted runs as paused', () => {
    const model = buildModel({ runs: [{ id: 'r1', actionId: 'scrape.full', status: 'running', createdAt: '2026-10-01T00:00:00Z' }, { id: 'r2', actionId: 'scrape.full', status: 'outcome_unknown', createdAt: '2026-09-01T00:00:00Z' }], artifacts: [] }, []);
    expect(model.runs.map(run => run.paused)).toEqual([false, false]);
    expect(model.runs[1].errorCode).toBe('scrape_interrupted');
  });
});
