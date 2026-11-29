/**
 * Drives `scrape.full` slices the way Zoer's resumable dispatcher does, against an in-memory catalog and a fake BC Bid,
 * with a fake clock. Every host call the worker would write is counted in bytes per step (what Zoer's output limit counts).
 */
import { readFileSync } from 'node:fs';
import { saveCatalogDocument } from '../../zoer/src/catalog';
import { FULL_SCOPE, fullScrapeSlice, type FullSliceOptions } from '../../zoer/src/full-scrape';
import { LISTING_URL } from '../../zoer/src/scrape';
import type { PageCapture } from '../../zoer/src/capture';

export const fixture = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8');
const detailHtml = fixture('detail/with-addenda.html');
export const idOf = (url: string) => url.match(/(\d+)$/)![1]!;

/** A source-shaped Open listing page with chosen process IDs, displayed total and countdown/closing text. */
export function grid(number: number, ids: (number | string)[], { last, total, endsIn = '35 days', closing = () => 'Apr 15, 2026', at = new Date().toISOString() }:
  { last: number; total?: string; endsIn?: string; closing?: (id: string) => string; at?: string }): PageCapture {
  const rows = ids.map(id => `<tr><td>Open</td><td>BC-${id}</td><td><a href="/page.aspx/en/bpm/process_manage_extranet/${id}">Opportunity ${id}</a></td><td>Services</td><td>RFP</td><td>Mar 08, 2026</td><td>${closing(String(id))}</td><td>${endsIn}</td><td>0</td><td>Mar 10, 2026</td><td>Ministry of Health</td><td>Ministry of Health</td><td>No</td></tr>`).join('');
  return { url: LISTING_URL, title: 'BC Bid', capturedAt: at, pagination: { currentPage: number, hasNext: number < last, visiblePages: [number] },
    html: `<html><body>${total ? `<div class="record-count">${total}</div>` : ''}<table id="body_x_grid_grd"><tbody>${rows}</tbody></table></body></html>` };
}
export const detailPage = (url: string, at = new Date().toISOString(), id = idOf(url)): PageCapture => ({ url, title: 'BC Bid', capturedAt: at,
  tabCoverage: { mode: 'discovered-public-tabs', available: ['Overview'], visited: ['Overview'], failures: [], complete: true },
  html: detailHtml.replace(/226320/g, id) });
export const browserCheck = (): PageCapture => ({ url: 'https://bcbid.gov.bc.ca/page.aspx/en/browser_check', title: 'Check', capturedAt: new Date().toISOString(), html: '<html></html>' });
export const rateLimited = (retryAfterMs = 120_000) => Object.assign(new Error(`bcbid.gov.bc.ca asked Zoer to wait (Retry-After); nothing was requested. [crawl retryAfterMs=${retryAfterMs}]`), { code: 'crawl_rate_limited' });

/** In-memory Zoer catalog with optimistic revisions (the subset the worker uses); logs every commit's entry sizes. */
export function memoryCatalog() {
  const records = new Map<string, any>(), entries = new Map<string, any>(), commits: { records: number; entries: Record<string, number> }[] = [];
  let revision = 1;
  const host = async (method: string, input: any): Promise<any> => {
    if (method === 'catalog.read') {
      const rows = [...records.values()].filter(r => input.ids ? input.ids.includes(r.id) : input.match
        ? r.kind === input.match.kind && r.data?.[input.match.field] === input.match.value : r.kind === input.kind && r.id > (input.after ?? ''))
        .sort((a, b) => a.id.localeCompare(b.id)).slice(0, input.limit ?? 200);
      return { primary: true, revision, records: structuredClone(rows), next: input.kind ? rows.at(-1)?.id ?? null : null };
    }
    if (method === 'catalog.workspace') return { revision, entries: input.keys.filter((key: string) => entries.has(key)).map((key: string) => ({ key, value: structuredClone(entries.get(key)) })) };
    if (method === 'catalog.commit') {
      if (input.revision !== revision) return { conflict: true };
      for (const row of input.records ?? []) records.set(row.id, structuredClone(row));
      for (const entry of input.entries ?? []) entries.set(entry.key, structuredClone(entry.value));
      commits.push({ records: (input.records ?? []).length, entries: Object.fromEntries((input.entries ?? []).map((entry: any) => [entry.key, Buffer.byteLength(JSON.stringify(entry.value))])) });
      return { revision: ++revision };
    }
    throw new Error(`Unexpected host method ${method}`);
  };
  return { host, records, entries, commits };
}

export function fakeClock(start = Date.parse('2026-11-30T08:00:00Z')) {
  let time = start;
  return { now: () => time, sleep: async (ms: number) => { time += ms; }, advance: (ms: number) => { time += ms; }, iso: () => new Date(time).toISOString() };
}

export type Site = (url: string, pageNumber: number | undefined, at: string) => PageCapture | Promise<PageCapture>;
export interface StepLog { step: number; kind: string; bytes: number; captures: number; envelope: any; startedAt: number; endedAt: number; deadline: number }
export interface CaptureLog { url: string; pageNumber?: number; startedAt: number; finishedAt: number; step: number }
export interface RunOptions {
  runId?: string; clock?: ReturnType<typeof fakeClock>; delaySeconds?: number; captureMs?: number; stepTimeoutMs?: number; maxSlices?: number;
  limits?: FullSliceOptions['limits']; maxConsecutive?: number;
  /** Zoer's per-step output limit (the manifest's `maxOutputBytes`); a step that writes more fails the run. Default 32 MiB. */
  maxOutputBytes?: number;
  /** Called for a needs-user envelope; return true to resume (the person handed the browser back). Default: stop. */
  onNeedsUser?: (envelope: any) => boolean;
  /** Ends the run with this slice still pending (the worker process died) when it returns true after a save. */
  killAfterSave?: (doc: any, saves: number) => boolean;
  /** Start from this host checkpoint (e.g. the stale one a killed worker left). */
  checkpoint?: unknown;
  paused?: () => boolean;
}

/**
 * Runs one Zoer run of `scrape.full` until done, needs-user (not resumed), a failure, or a simulated kill. Like Zoer, a
 * step that runs past `deadlineAt` or writes more than `maxOutputBytes` fails the run (here: the promise rejects).
 */
export async function runFull(db: ReturnType<typeof memoryCatalog>, site: Site, options: RunOptions = {}) {
  const runId = options.runId ?? 'run-1', clock = options.clock ?? fakeClock(), stepMs = options.stepTimeoutMs ?? 900_000;
  const steps: StepLog[] = [], captures: CaptureLog[] = [];
  let checkpoint: unknown = options.checkpoint ?? null, attempt = 0, bytes = 0, step = 0, saves = 0, stepCaptures = 0;
  const counted = (method: string, input: any) => { bytes += Buffer.byteLength(JSON.stringify({ protocolVersion: '1', kind: 'host-call', requestId: `bcbid-${step}`, method, input })) + 1; return db.host(method, input); };
  for (;;) {
    if (++step > (options.maxSlices ?? 10_000)) throw new Error('Too many slices');
    bytes = 0; stepCaptures = 0;
    let killed!: () => void;
    const death = new Promise<'killed'>(resolve => { killed = () => resolve('killed'); });
    const save = async (doc: any) => {
      for (let i = 0; ; i++) {
        try {
          const id = await saveCatalogDocument(counted, doc, runId);
          if (options.killAfterSave?.(doc, ++saves)) { killed(); await new Promise(() => undefined); }
          return id;
        } catch (error) { if ((error as Error).message !== 'Catalog changed; retry transaction.' || i === 3) throw error; }
      }
    };
    const capture = async (url: string, pageNumber?: number) => {
      bytes += Buffer.byteLength(JSON.stringify({ method: 'browser.capture-url', input: { ticket: 'x'.repeat(43), url, pageNumber } })) + 40;
      stepCaptures++;
      const startedAt = clock.now();
      clock.advance(options.captureMs ?? 5_000);
      const log = { url, pageNumber, startedAt, finishedAt: 0, step };
      captures.push(log);
      try { return await site(url, pageNumber, clock.iso()); } finally { log.finishedAt = clock.now(); }
    };
    const startedAt = clock.now(), deadline = startedAt + stepMs;
    const slice = fullScrapeSlice(counted, capture, save, { scope: FULL_SCOPE }, runId, { step, checkpoint, attempt, deadlineAt: new Date(deadline).toISOString() },
      { now: clock.now, sleep: clock.sleep, delaySeconds: options.delaySeconds ?? 30, bytesWritten: () => bytes, limits: options.limits, paused: options.paused });
    const result: any = await Promise.race([slice, death]);
    if (result === 'killed') return { killed: true as const, steps, captures, checkpoint };
    if (clock.now() > deadline) throw new Error(`Step ${step} ran ${(clock.now() - deadline) / 1000} s past its deadline: Zoer stops it with "timeout" and fails the run.`);
    if (bytes > (options.maxOutputBytes ?? 32 * 1024 * 1024)) throw new Error(`Step ${step} wrote ${bytes} bytes: Zoer stops it with "exceeded its output limit".`);
    const envelope = result;
    bytes += Buffer.byteLength(JSON.stringify({ protocolVersion: '1', runId, ok: true, output: envelope })) + 1;
    steps.push({ step, kind: envelope.resumable ?? (envelope.paused ? 'paused' : 'unknown'), bytes, captures: stepCaptures, envelope, startedAt, endedAt: clock.now(), deadline });
    if (envelope.paused) { checkpoint = envelope.checkpoint ?? checkpoint; return { paused: envelope, steps, captures, checkpoint }; }
    if (envelope.resumable === 'done') return { output: envelope.output, steps, captures, checkpoint };
    if (envelope.resumable === 'needs-user') {
      checkpoint = envelope.checkpoint;
      if (!options.onNeedsUser?.(envelope)) return { needsUser: envelope, steps, captures, checkpoint };
      attempt = 0; continue;
    }
    if (envelope.resumable === 'retry') {
      checkpoint = envelope.checkpoint ?? checkpoint;
      if (++attempt > (options.maxConsecutive ?? 8)) return { retriesExhausted: envelope, steps, captures, checkpoint };
      clock.advance(Math.max(30_000, envelope.retryAfterMs ?? 0)); continue;
    }
    checkpoint = envelope.checkpoint; attempt = 0; clock.advance(envelope.waitMs ?? 0);
  }
}

/** A plain BC Bid with `pages` listing pages of `perPage` unique notices starting at `first`. */
export function plainSite(pages: number, perPage: number, first = 300001, extra: { total?: string } = {}): Site {
  return (url, number, at) => url === LISTING_URL
    ? grid(number!, Array.from({ length: perPage }, (_, i) => first + (number! - 1) * perPage + i), { last: pages, total: extra.total, at })
    : detailPage(url, at);
}

/** A detail page with about `chars` more characters of public summary text, for record sizes like live (12–30 KB). */
export function largeDetailPage(url: string, at: string, chars: number): PageCapture {
  const page = detailPage(url, at);
  const filler = `<div class="field readonly"><label><span class="label-field">Summary Details</span></label><div class="control-wrapper"><p>${'Public opportunity text. '.repeat(Math.ceil(chars / 24))}</p></div></div>`;
  return { ...page, html: page.html.replace('</body>', filler + '</body>') };
}
