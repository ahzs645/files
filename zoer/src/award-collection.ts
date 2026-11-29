import { createHash } from 'node:crypto';
import { contractAwardIdentity } from '../../packages/shared/src/contractAwards';
import { nextImportBatch } from '../dashboard/procurement/import-batches';
import { BIDSANDTENDERS_PORTALS } from '../dashboard/procurement/portals';
import { awardCollectionKey } from '../dashboard/procurement/source-adapters';
import * as canadaBuys from './award-sources/canadabuys';
import * as bidsAwards from './award-sources/bidsandtenders';
import * as siteAwards from './award-sources/municipal-sites';
import { saveCatalogDocument } from './catalog';
import type { CollectProgress, ResumableRequest } from './collection-run';
import { errorOf, hostNetFetch } from './connector-collection';
import { bidsAndTendersDate, detailUrl, parseListingPage, readSearchForm, type ListingRow } from './connectors/bidsandtenders';
import { ConnectorError, crawlRefusal, httpFailure, isBudgetError, transientFailure, type TransientFailure } from './connectors/errors';
import type { NetFetch } from './connectors/types';
import { isPauseError, ZoerPausedError } from './pause';
import { catalogTransaction, type Host } from './procurement-collection';

/**
 * `awards.collect`: contract awards from public sources other than BC Bid, into the award catalog, as a Zoer resumable
 * action (one CanadaBuys fiscal year or one bids&tenders portal per unit; a unit may take several steps).
 *
 * - `canadabuys`: per fiscal year, HEAD then GET (once per run) the published open-data award-notice and
 *   contract-history CSVs under /opendata/pub/ (no notice pages: the host's robots.txt disallows all but search
 *   engines and the plugin's crawl policy exempts it, as for the open-tender CSV), keep BC-relevant rows
 *   (`bcMatch`), combine both files per reference and save in batches; the cursor (`offset` over a checksummed receipt)
 *   is committed with each batch. The same files on the next run are recognised and skipped.
 * - `bidsandtenders`: per portal, the session search for `status=Awarded` (newest closing first), then the public page
 *   of each awarded notice not saved yet. At most STEP_REQUESTS requests per step; the cursor (search offset and the
 *   pages that could not be read on it) is committed with the awards, so a later step or run continues there.
 * - `municipal-sites`: per regional-district site that publishes results (RDCK, RDBN, TNRD), one GET of its bids page
 *   and every award on it (award-sources/municipal-sites.ts). Unchanged awards are skipped by the catalog.
 *
 * Records are written by `saveCatalogDocument` (scope `source-collection`): the shared award identity
 * (`<sourceId>:award-v2:id:<sourceAwardId>`), money parsing, buyer mapping and unchanged-record skipping.
 * State per source: `procurement:awards:<sourceId>:collection` (see CONNECTORS.md, award sources). Saved awards are
 * never deleted; a notice missing from a later listing is kept.
 */
export const AWARD_SOURCES = ['canadabuys', 'bidsandtenders', 'municipal-sites'] as const;
export type AwardSourceId = typeof AWARD_SOURCES[number];
export const PORTAL_RETRIES = 3;
/** Requests one bids&tenders step may make (the action allows 64; pacing is 5 s per request on each portal). */
export const STEP_REQUESTS = 60;
/** A step stops starting requests this close to its deadline. */
const DEADLINE_MARGIN_MS = 45_000;
const LEASE_MS = 10 * 60_000;
/** Awards saved per catalog transaction while reading notice pages. */
const FLUSH_RECORDS = 50;

export interface AwardsCollectInput {
  sourceId: 'all' | AwardSourceId; mode?: 'resume' | 'restart';
  fiscalYears?: string[]; datasets?: canadaBuys.AwardDataset[]; bcMatch?: canadaBuys.BcMatch[];
  portals?: string[]; since?: string;
}
export interface AwardCheckpoint {
  v: 1; action: 'awards'; sourceId: string; startedAt: string;
  sources: AwardSourceId[]; index: number;
  /** Units of the current source (fiscal years or portal ids), the one being worked on, and steps spent on it. */
  units: string[]; unitIndex: number; unitSlices: number;
  results: SourceResult[];
}
export type SourceOutcome = 'complete' | 'partial' | 'failed' | 'busy';
export interface SourceResult {
  sourceId: string; outcome: SourceOutcome; status?: string; error?: { code: string; message: string } | null;
  units?: { total: number; complete: number; incomplete: number; failed: number; notRun: number };
}
export type AwardSlice =
  | { resumable: 'continue'; checkpoint: AwardCheckpoint; progress?: CollectProgress }
  | { resumable: 'done'; output: unknown; progress?: CollectProgress }
  | { resumable: 'retry'; checkpoint: AwardCheckpoint; error: { code: string; message: string }; retryAfterMs?: number }
  | { paused: true; checkpoint: AwardCheckpoint | null };
export interface AwardDeps { now?: () => string }

const LABELS: Record<AwardSourceId, string> = { canadabuys: 'CanadaBuys awards', bidsandtenders: 'bids&tenders awards', 'municipal-sites': 'Local government website awards' };
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
const progress = (phase: string, done?: number, total?: number): CollectProgress => ({ phase: short(phase, 80), ...(done !== undefined ? { done, total, unit: 'items' as const } : {}) });
const fail = (message: string, code: string): never => { throw new ConnectorError(code, message); };
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The request, checked before anything is fetched; options that do not apply to the requested source are refused. */
export function validAwardsInput(input: any, today: string): asserts input is AwardsCollectInput {
  const bad = () => { throw new Error('Invalid award collection request.'); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) bad();
  const allowed = ['sourceId', 'mode', 'fiscalYears', 'datasets', 'bcMatch', 'portals', 'since'];
  if (Object.keys(input).some(key => !allowed.includes(key)) || !['all', ...AWARD_SOURCES].includes(input.sourceId)) bad();
  if (input.mode !== undefined && !['resume', 'restart'].includes(input.mode)) bad();
  const list = (value: unknown, valid: (item: unknown) => boolean, max: number) => value === undefined
    || (Array.isArray(value) && value.length > 0 && value.length <= max && new Set(value).size === value.length && value.every(valid));
  const cb = ['all', 'canadabuys'].includes(input.sourceId), bt = ['all', 'bidsandtenders'].includes(input.sourceId);
  if (!list(input.fiscalYears, item => canadaBuys.validFiscalYear(item, today), 20) || (input.fiscalYears && !cb)) bad();
  if (!list(input.datasets, item => canadaBuys.AWARD_DATASETS.includes(item as any), 2) || (input.datasets && !cb)) bad();
  if (!list(input.bcMatch, item => canadaBuys.BC_MATCHES.includes(item as any), 3) || (input.bcMatch && !cb)) bad();
  // `portals` names bids&tenders portals or award-publishing local government sites, for that one source only.
  const portalList = input.sourceId === 'municipal-sites' ? siteAwards.AWARD_SITE_PORTALS : BIDSANDTENDERS_PORTALS;
  if (!list(input.portals, item => portalList.some(portal => portal.id === item), portalList.length) || (input.portals && !['bidsandtenders', 'municipal-sites'].includes(input.sourceId))) bad();
  if (input.since !== undefined && (typeof input.since !== 'string' || !DAY.test(input.since) || !bt)) bad();
}

function unitsFor(sourceId: AwardSourceId, input: AwardsCollectInput, today: string): string[] {
  if (sourceId === 'canadabuys') return input.fiscalYears ? [...input.fiscalYears].sort() : [canadaBuys.fiscalYearOf(today)];
  // `portals` applies to the one source it was given for (never with `all`).
  const portals = sourceId === 'municipal-sites' ? siteAwards.AWARD_SITE_PORTALS : BIDSANDTENDERS_PORTALS;
  return portals.filter(portal => !input.portals || input.portals.includes(portal.id)).map(portal => portal.id);
}

function readCheckpoint(value: any, input: any): AwardCheckpoint | null {
  if (!value || typeof value !== 'object' || value.v !== 1 || value.action !== 'awards' || value.sourceId !== input?.sourceId) return null;
  if (!Array.isArray(value.sources) || !Number.isInteger(value.index) || value.index < 0 || value.index >= value.sources.length
    || !Array.isArray(value.units) || !Number.isInteger(value.unitIndex) || !Number.isInteger(value.unitSlices) || !Array.isArray(value.results)) return null;
  return value as AwardCheckpoint;
}

interface Run {
  host: Host; input: AwardsCollectInput; runId: string; now: () => string; resumable: ResumableRequest; cp: AwardCheckpoint;
  /** The current source's state as this run last wrote it (Zoer's lock keeps other runs of this source out). */
  state: any;
}
const sourceOf = (run: Run) => run.cp.sources[run.cp.index];
const keyOf = (run: Run) => awardCollectionKey(sourceOf(run));
const leaseUntil = (run: Run) => {
  const deadline = Date.parse(run.resumable.deadlineAt);
  return new Date(Number.isFinite(deadline) ? deadline : Date.parse(run.now()) + LEASE_MS).toISOString();
};
const nearDeadline = (run: Run) => {
  const deadline = Date.parse(run.resumable.deadlineAt);
  return Number.isFinite(deadline) && deadline - Date.parse(run.now()) < DEADLINE_MARGIN_MS;
};

/** Write the source state alone (no records). */
async function writeState(run: Run, build: (current: any) => any) {
  run.state = await catalogTransaction(run.host, keyOf(run), async current => {
    if (current.ownerRunId && current.ownerRunId !== run.runId && current.status === 'running' && Date.parse(current.leaseUntil) > Date.parse(run.now())) fail('Another run is collecting these awards.', 'collection_conflict');
    return { entries: [{ key: keyOf(run), value: build(current) }] };
  });
  return run.state;
}
const withUnit = (state: any, unit: string, value: any) => ({ ...state, units: { ...(state.units ?? {}), [unit]: value } });

/** Save awards and the source state together; a conflict re-reads and retries (the state is this run's alone). */
async function saveAwards(run: Run, records: any[], state: any, fileName: string) {
  const doc = { version: 1, kind: 'awards', scope: 'source-collection', records, fileName, capturedAt: run.now(), stateEntries: [{ key: keyOf(run), value: state }] };
  for (let attempt = 0; ; attempt++) {
    try { await saveCatalogDocument(run.host, doc, run.runId); break; }
    catch (error) { if ((error as Error).message !== 'Catalog changed; retry transaction.' || attempt >= 3) throw error; }
  }
  run.state = state;
}

/** Claim the source for this run (new source, or a later step of the same run). */
async function claimSource(run: Run) {
  const startedAt = run.now();
  return writeState(run, current => {
    if (current.status === 'running' && current.ownerRunId !== run.runId && Date.parse(current.leaseUntil) > Date.parse(startedAt)) fail(`${LABELS[sourceOf(run)]} are being collected by another run.`, 'collection_busy');
    return { ...current, version: 1, sourceId: sourceOf(run), status: 'running', ownerRunId: run.runId, leaseUntil: leaseUntil(run), error: null,
      ...(run.cp.unitIndex === 0 && run.cp.unitSlices === 0 ? { lastAttemptedAt: startedAt } : {}) };
  });
}

type UnitResult = { done: true } | { done: false; phase: string; doneCount?: number; total?: number };

// ---------------------------------------------------------------- CanadaBuys: one fiscal year

async function canadaBuysYear(run: Run, fiscalYear: string): Promise<UnitResult> {
  const { host, input, now } = run;
  const datasets = canadaBuys.AWARD_DATASETS.filter(dataset => (input.datasets ?? canadaBuys.AWARD_DATASETS).includes(dataset)), bcMatch = canadaBuys.BC_MATCHES.filter(match => (input.bcMatch ?? canadaBuys.DEFAULT_BC_MATCH).includes(match));
  const previous = run.state.units?.[fiscalYear] ?? {}, attemptedAt = now();
  const files: Record<string, any> = {}, rows: Partial<Record<canadaBuys.AwardDataset, canadaBuys.Row[]>> = {};
  for (const dataset of datasets) {
    const url = canadaBuys.fileUrl(dataset, fiscalYear), label = `CanadaBuys ${canadaBuys.DATASET_LABELS[dataset]} ${fiscalYear}`;
    if (!canadaBuys.publishedFor(dataset, fiscalYear)) { files[dataset] = { status: 'not_published' }; continue; }
    const head = await host('network.fetch', { url, method: 'HEAD', headers: {} });
    if (head.status === 404) { files[dataset] = { status: 'not_found', url }; continue; }
    if (head.status !== 200) throw httpFailure(label, head.status, head.retryAfterMs);
    const length = Number(head.headers?.['content-length']);
    if (Number.isFinite(length) && length > canadaBuys.MAX_FILE_BYTES) { files[dataset] = { status: 'too_large', url, bytes: length }; continue; }
    let response: any;
    try { response = await host('network.fetch', { url, method: 'GET', headers: { accept: 'text/csv' } }); }
    catch (error) {
      if (/exceeded its size limit/i.test(String((error as Error)?.message))) { files[dataset] = { status: 'too_large', url }; continue; }
      throw error;
    }
    if (response.status !== 200) throw httpFailure(label, response.status, response.retryAfterMs);
    if (typeof response.bodyBase64 !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(response.bodyBase64)) fail(`${label} response is malformed.`, 'source_size');
    const bytes = Buffer.from(response.bodyBase64, 'base64');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return fail(`${label} is not UTF-8 text.`, 'source_encoding'); }
    const parsed = canadaBuys.parseAwardCsv(text, dataset);
    rows[dataset] = parsed.rows;
    files[dataset] = { status: 'read', url, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), lastModified: response.headers?.['last-modified'] ?? null, rows: parsed.rows.length };
  }
  const problems = Object.entries(files).filter(([, file]) => file.status !== 'read');
  const problemText = problems.map(([dataset, file]) => `${canadaBuys.DATASET_LABELS[dataset as canadaBuys.AwardDataset]} ${file.status === 'too_large' ? `larger than Zoer's 20 MiB response limit${file.bytes ? ` (${(file.bytes / 1048576).toFixed(1)} MiB)` : ''}` : file.status === 'not_found' ? 'not published (HTTP 404)' : 'not published for this fiscal year'}`).join('; ');
  const problemCode = problems.some(([, file]) => file.status === 'too_large') ? 'source_too_large' : 'source_not_found';
  if (!rows['award-notices'] && !rows['contract-history']) {
    await writeState(run, current => withUnit(current, fiscalYear, { ...previous, status: 'failed', runId: run.runId, attemptedAt, files,
      error: { code: problemCode, message: `Nothing could be read for ${fiscalYear}: ${problemText}. Saved awards are kept.` } }));
    return { done: true };
  }
  const records = canadaBuys.awardRecords({ notices: rows['award-notices'], history: rows['contract-history'] }, bcMatch);
  const receipt = createHash('sha256').update(JSON.stringify([canadaBuys.PARSER_VERSION, bcMatch, datasets.map(dataset => files[dataset]?.sha256 ?? files[dataset]?.status)])).digest('hex');
  const restart = input.mode === 'restart' && run.cp.unitSlices === 0;
  const same = !restart && previous.receipt === receipt && Number.isInteger(previous.offset) && previous.offset <= records.length;
  let offset = same ? previous.offset : 0;
  const finished = (status: string, extra: any = {}) => ({
    ...previous, status, runId: run.runId, attemptedAt, retrievedAt: attemptedAt, files, receipt, bcMatch, offset, total: records.length,
    sourceRows: Object.fromEntries(Object.entries(rows).map(([dataset, list]) => [dataset, list!.length])),
    ...(status === 'complete' ? { lastSuccessAt: now(), error: null }
      : status === 'incomplete' ? { error: { code: problemCode, message: `Read ${Object.keys(rows).map(id => canadaBuys.DATASET_LABELS[id as canadaBuys.AwardDataset]).join(' and ')}; ${problemText}. Saved awards are kept.` } }
      : { error: null }),
    ...extra,
  });
  const fileName = `CanadaBuys awards ${fiscalYear}`;
  if (same && offset === records.length) {
    await writeState(run, current => withUnit(current, fiscalYear, finished(problems.length ? 'incomplete' : 'complete', { unchanged: true })));
    return { done: true };
  }
  // Every batch is saved in this step: each file is downloaded once per run (canadabuys.canada.ca's robots.txt
  // disallows all but search engines; only its published open-data files are read, never notice pages). Should the step
  // deadline come first, the year is left incomplete with its cursor and the next run continues it from the same files.
  while (offset < records.length) {
    if (nearDeadline(run)) {
      await writeState(run, current => withUnit(current, fiscalYear, finished('incomplete', { error: { code: 'time_budget', message: `Saved ${offset} of ${records.length} awards before the step ended; the next run continues from the same files. Saved awards are kept.` } })));
      return { done: true };
    }
    const batch = nextImportBatch(records, offset);
    offset += batch.length;
    const last = offset === records.length;
    await saveAwards(run, batch, withUnit(run.state, fiscalYear, finished(last ? (problems.length ? 'incomplete' : 'complete') : 'running', { unchanged: false })), fileName);
  }
  if (!records.length) await writeState(run, current => withUnit(current, fiscalYear, finished(problems.length ? 'incomplete' : 'complete', { unchanged: false })));
  return { done: true };
}

// ---------------------------------------------------------------- bids&tenders: one portal

const awardId = (sourceAwardId: string) => 'award:' + contractAwardIdentity({ sourceId: bidsAwards.SOURCE_ID, sourceAwardId, opportunityId: null, opportunityDescription: '', opportunityType: null,
  issuingOrganization: null, issuingLocation: null, contractNumber: null, contactEmail: null, contractValueText: null, currency: null, successfulSupplier: null,
  supplierAddress: null, awardDate: null, justification: null }).key;

/** A NetFetch that counts its requests against the step's share. */
function countedFetch(host: Host) {
  const fetch = hostNetFetch(host);
  const counter = { used: 0 };
  const counted: NetFetch = request => { counter.used++; return fetch(request); };
  return { fetch: counted, counter };
}

async function bidsPortal(run: Run, portalId: string): Promise<UnitResult> {
  const { host, input, now } = run;
  const portal = BIDSANDTENDERS_PORTALS.find(item => item.id === portalId)!;
  const previous = run.state.units?.[portalId] ?? {};
  const restart = input.mode === 'restart' && run.cp.unitSlices === 0;
  // A pass interrupted earlier (this run or another) continues at its cursor; counters belong to that pass.
  const continuing = !restart && previous.cursor && typeof previous.cursor.start === 'number';
  // `restart` starts a pass from the newest notice and reads every notice page again (`refresh`), saved or not.
  const pass = continuing ? previous : { noticesListed: 0, detailsRead: 0, awardsSaved: 0, detailsFailed: 0, warnings: [] as string[], passStartedAt: now(), refresh: restart };
  /** `start`: search offset of the current page; `skip`: its notices already handled in this pass. */
  let cursor: { start: number; skip: string[] } = continuing ? { start: previous.cursor.start, skip: [...(previous.cursor.skip ?? [])] } : { start: 0, skip: [] };
  const counts = { noticesListed: pass.noticesListed ?? 0, detailsRead: pass.detailsRead ?? 0, awardsSaved: pass.awardsSaved ?? 0, detailsFailed: pass.detailsFailed ?? 0 };
  const warnings: string[] = [...(pass.warnings ?? [])];
  let total = -1;
  const unitState = (status: string, extra: any = {}) => ({
    ...previous, status, runId: run.runId, attemptedAt: now(), passStartedAt: pass.passStartedAt ?? now(), refresh: pass.refresh === true, cursor, ...counts,
    ...(total >= 0 ? { listedTotal: total } : {}), warnings: [...new Set(warnings)].slice(-10), error: null, ...extra,
  });
  const { fetch, counter } = countedFetch(host);
  const outOfBudget = () => counter.used >= STEP_REQUESTS || nearDeadline(run);
  let pending: any[] = [];
  const flush = async (status = 'running', extra: any = {}) => {
    const records = pending; pending = [];
    counts.awardsSaved += records.length;
    await saveAwards(run, records, withUnit(run.state, portalId, unitState(status, extra)), `bids&tenders awards · ${portal.label}`);
  };
  const paused = async () => { await flush(); return { done: false as const, phase: `bids&tenders awards: ${portal.label}`, doneCount: cursor.start, total: run.state.units?.[portalId]?.listedTotal }; };

  try {
    const home = await fetch({ url: portal.url, accept: 'text/html' });
    if (home.status !== 200) throw httpFailure(`${portal.label} bids homepage`, home.status, home.retryAfterMs);
    const form = readSearchForm(home.text);
    for (let page = Math.floor(cursor.start / bidsAwards.PAGE_SIZE); page < bidsAwards.MAX_PAGES; page++) {
      if (outOfBudget()) return paused();
      const response = await fetch({ url: bidsAwards.awardedSearchUrl(portal, form.nodeId, cursor.start), method: 'POST', form: { keywords: '', __RequestVerificationToken: form.token }, accept: 'application/json' });
      if (response.status >= 300 && response.status < 400) fail(`${portal.label} refused the awarded search (HTTP ${response.status}): the session cookie from its homepage was not sent back.`, 'source_session');
      if (response.status !== 200) throw httpFailure(`${portal.label} awarded search`, response.status, response.retryAfterMs);
      const listing = parseListingPage(response.text);
      total = listing.total;
      const rows = listing.data;
      // Older than `since` (closing date): not read. Newest first, so a page that is all older ends the pass.
      const recent = (row: ListingRow) => { const day = bidsAndTendersDate(row.DateClosingDisplay); return !input.since || !day || day >= input.since; };
      const wanted = rows.filter(row => recent(row) && !cursor.skip.includes(row.Id.toLowerCase()));
      const saved = new Set<string>();
      const ids = wanted.map(row => awardId(bidsAwards.awardKey(portal, row.Id)));
      for (let i = 0; i < ids.length; i += 200) for (const record of (await host('catalog.read', { ids: ids.slice(i, i + 200) })).records) saved.add(record.id);
      const missing = pass.refresh ? wanted : wanted.filter((row, index) => !saved.has(ids[index]));
      for (const row of missing) {
        if (outOfBudget()) return paused();
        const id = row.Id.toLowerCase();
        const detail = await fetch({ url: detailUrl(portal, id), accept: 'text/html' });
        if (detail.status === 429 || detail.status === 408 || detail.status >= 500) throw httpFailure(`${portal.label} notice page`, detail.status, detail.retryAfterMs);
        const notice = detail.status === 200 ? bidsAwards.parseAwardedNotice(detail.text) : undefined;
        // Handled on this page (saved with the same commit as the cursor, or failed until the next pass).
        cursor.skip.push(id);
        if (!notice) {
          counts.detailsFailed++;
          warnings.push(`Notice pages could not be read (${detail.status === 200 ? 'unrecognized page' : `HTTP ${detail.status}`}); those awards are tried again on the next pass.`);
          continue;
        }
        counts.detailsRead++;
        if (!notice.awardedStore) warnings.push('Some awarded notice pages show no awarded-vendor list; those awards are saved without a supplier.');
        pending.push(...bidsAwards.awardRecords(row, portal, notice));
        if (pending.length >= FLUSH_RECORDS) await flush();
      }
      // A page counts as listed once all of it was handled, so a step that stops part-way never counts it twice.
      counts.noticesListed += rows.length;
      cursor = { start: cursor.start + rows.length, skip: [] };
      const end = !rows.length || cursor.start >= total || rows.length < bidsAwards.PAGE_SIZE || (input.since && rows.every(row => !recent(row)));
      if (end) break;
      if (page === bidsAwards.MAX_PAGES - 1) warnings.push(`${portal.label} lists ${total} awarded notices; this pass read the first ${cursor.start}.`);
    }
  } catch (error) {
    // Awards already read are kept before the step ends (a pause still allows catalog calls).
    if (pending.length) await flush().catch(() => undefined);
    throw error;
  }
  const incomplete = counts.detailsFailed > 0 || (total >= 0 && cursor.start < total && !input.since);
  await flush(incomplete ? 'incomplete' : 'complete', {
    listedTotal: total < 0 ? undefined : total, cursor: null,
    ...(incomplete ? { error: { code: counts.detailsFailed ? 'details_failed' : 'listing_truncated', message: `${counts.detailsFailed ? `${counts.detailsFailed} notice page(s) could not be read` : 'The awarded listing was longer than this pass reads'}; the next pass tries again. Saved awards are kept.` } }
      : { lastSuccessAt: now() }),
  });
  return { done: true };
}

// ---------------------------------------------------------------- local government websites: one site

async function siteUnit(run: Run, portalId: string): Promise<UnitResult> {
  const portal = siteAwards.AWARD_SITE_PORTALS.find(item => item.id === portalId)!;
  const previous = run.state.units?.[portalId] ?? {}, attemptedAt = run.now();
  const response = await hostNetFetch(run.host)({ url: portal.listUrls[0], accept: 'text/html' });
  if (response.status !== 200) throw httpFailure(`${portal.label} bids page`, response.status, response.retryAfterMs);
  const { records, warnings } = siteAwards.siteAwards(portal, response.text);
  const unit = (status: string) => ({ ...previous, status, runId: run.runId, attemptedAt, retrievedAt: attemptedAt, awardsListed: records.length,
    warnings: warnings.slice(0, 10), error: null, ...(status === 'complete' ? { lastSuccessAt: run.now() } : {}) });
  if (!records.length) { await writeState(run, current => withUnit(current, portalId, unit('complete'))); return { done: true }; }
  // The page is read once per run; every batch is saved in this step.
  for (let offset = 0; offset < records.length; offset += FLUSH_RECORDS) {
    const last = offset + FLUSH_RECORDS >= records.length;
    await saveAwards(run, records.slice(offset, offset + FLUSH_RECORDS), withUnit(run.state, portalId, unit(last ? 'complete' : 'running')), `Local government awards · ${portal.label}`);
  }
  return { done: true };
}

// ---------------------------------------------------------------- run plumbing

function unitOutcome(state: any, units: string[]) {
  const statuses = units.map(id => state?.units?.[id]?.runId ? state.units[id].status : 'not-run'), by = (status: string) => statuses.filter(item => item === status).length;
  return { total: units.length, complete: by('complete'), incomplete: by('incomplete'), failed: by('failed'), notRun: by('not-run') };
}

async function finishSource(run: Run): Promise<SourceResult> {
  const units = run.cp.units, counts = unitOutcome(run.state, units);
  const visited = (id: string) => run.state.units?.[id]?.runId === run.runId;
  const complete = units.every(id => visited(id) && run.state.units[id].status === 'complete');
  const problems = units.filter(id => !visited(id) || run.state.units[id].status !== 'complete');
  const first = problems.map(id => run.state.units?.[id]?.error).find(Boolean);
  const state = await writeState(run, current => ({ ...current, status: complete ? 'complete' : 'incomplete', leaseUntil: null,
    ...(complete ? { lastSuccessAt: run.now(), error: null } : { error: { code: first?.code ?? 'units_incomplete', message: `${problems.length} of ${units.length} ${sourceOf(run) === 'canadabuys' ? 'fiscal year(s)' : 'portal(s)'} incomplete or failed${first ? `: ${first.message}` : ''}`.slice(0, 2000), at: run.now() } }) }));
  const outcome: SourceOutcome = complete ? 'complete' : counts.failed === counts.total ? 'failed' : 'partial';
  return { sourceId: sourceOf(run), outcome, status: state.status, error: state.error ? { code: state.error.code, message: short(state.error.message, 300) } : null, units: counts };
}

function advance(run: Run, result: SourceResult): AwardSlice {
  const cp = run.cp;
  cp.results.push(result);
  cp.index++; cp.units = []; cp.unitIndex = 0; cp.unitSlices = 0;
  if (cp.index < cp.sources.length) return { resumable: 'continue', checkpoint: cp, progress: progress(`${LABELS[cp.sources[cp.index]]}: starting`, cp.index, cp.sources.length) };
  const ran = cp.results.filter(item => item.outcome !== 'busy');
  // Only when every source that ran failed does the run fail (and Zoer stops its schedule).
  if (ran.length && ran.every(item => item.outcome === 'failed')) throw new Error(`Award collection failed: ${ran.map(item => `${item.sourceId} (${item.error?.code ?? 'failed'}${item.error?.message ? `: ${item.error.message}` : ''})`).join(', ')}. Saved awards are kept.`);
  const status = cp.results.every(item => item.outcome === 'complete') ? 'complete' : 'incomplete';
  // No top-level `failed`: Zoer reads a numeric `failed` as failed records.
  return { resumable: 'done', output: { sourceId: cp.sourceId, status, startedAt: cp.startedAt, finishedAt: run.now(), sources: cp.results }, progress: progress('Awards: done') };
}

const retryEnvelope = (cp: AwardCheckpoint, failure: TransientFailure): AwardSlice =>
  ({ resumable: 'retry', checkpoint: cp, error: { code: failure.code, message: short(failure.message, 2000) }, ...(failure.retryAfterMs !== undefined ? { retryAfterMs: failure.retryAfterMs } : {}) });

/** A unit that failed for good: recorded on the unit, and the run goes on. */
async function failUnit(run: Run, unit: string, error: unknown) {
  const portal = sourceOf(run) === 'municipal-sites' ? siteAwards.AWARD_SITE_PORTALS.find(item => item.id === unit)
    : sourceOf(run) === 'bidsandtenders' ? BIDSANDTENDERS_PORTALS.find(item => item.id === unit) : undefined;
  const mapped: any = portal ? crawlRefusal(error, { label: portal.label, url: portal.url, host: portal.host }) ?? error : error;
  const failure = errorOf(mapped), status = mapped?.portalStatus === 'not-run' ? 'not-run' : 'failed';
  await writeState(run, current => withUnit(current, unit, { ...current.units?.[unit], status, runId: run.runId, attemptedAt: run.now(), error: failure }));
}

async function unitSlice(run: Run): Promise<AwardSlice> {
  const cp = run.cp, sourceId = sourceOf(run);
  if (cp.unitIndex === 0 && cp.unitSlices === 0 && !cp.units.length) cp.units = unitsFor(sourceId, run.input, run.now().slice(0, 10));
  try { await claimSource(run); }
  catch (error) {
    if ((error as any)?.code === 'collection_busy' && cp.sources.length > 1) return advance(run, { sourceId, outcome: 'busy', error: errorOf(error) });
    throw error;
  }
  while (cp.unitIndex < cp.units.length) {
    const unit = cp.units[cp.unitIndex];
    let result: UnitResult;
    try { result = sourceId === 'canadabuys' ? await canadaBuysYear(run, unit) : sourceId === 'municipal-sites' ? await siteUnit(run, unit) : await bidsPortal(run, unit); }
    catch (error) {
      if (isPauseError(error) || (error as any)?.code === 'collection_conflict') throw error;
      const transient = transientFailure(error) ?? (isBudgetError(error) ? { code: 'network_budget', message: errorOf(error).message } : null);
      if (transient && run.resumable.attempt < PORTAL_RETRIES) return retryEnvelope(cp, transient);
      await failUnit(run, unit, error);
      result = { done: true };
    }
    if (!result.done) { cp.unitSlices++; return { resumable: 'continue', checkpoint: cp, progress: progress(result.phase, result.doneCount, result.total) }; }
    cp.unitIndex++; cp.unitSlices = 0;
    // One unit per step: the next one starts with a fresh request budget.
    if (cp.unitIndex < cp.units.length) return { resumable: 'continue', checkpoint: cp, progress: progress(`${LABELS[sourceId]}: ${cp.units[cp.unitIndex]}`, cp.unitIndex, cp.units.length) };
  }
  return advance(run, await finishSource(run));
}

async function cancelSlice(run: Run): Promise<AwardSlice> {
  await catalogTransaction(run.host, keyOf(run), async current => {
    if (current.ownerRunId !== run.runId || current.status !== 'running') return { entries: [{ key: keyOf(run), value: current }] };
    return { entries: [{ key: keyOf(run), value: { ...current, status: 'paused', leaseUntil: null, error: { code: 'cancelled', message: 'Award collection was cancelled. Saved awards are kept; the next run continues where it stopped.', at: run.now() } } }] };
  }).catch(() => undefined);
  return { resumable: 'done', output: { sourceId: run.cp.sourceId, status: 'cancelled' } };
}

/** One resumable step of `awards.collect`. A pause returns `{ paused, checkpoint }`; temporary source failures `retry`. */
export async function awardsSlice(host: Host, input: any, runId: string, resumable: ResumableRequest, deps: AwardDeps = {}): Promise<AwardSlice> {
  const now = deps.now ?? (() => new Date().toISOString());
  const saved = readCheckpoint(resumable.checkpoint, input);
  let cp: AwardCheckpoint;
  if (saved) cp = structuredClone(saved);
  else {
    if (resumable.cancelling) return { resumable: 'done', output: { sourceId: input?.sourceId, status: 'cancelled' } };
    validAwardsInput(input, now().slice(0, 10));
    if (!(await host('catalog.read', { ids: [] })).primary) throw new Error('Initialize the existing procurement catalog before collecting awards.');
    cp = { v: 1, action: 'awards', sourceId: input.sourceId, startedAt: now(), sources: input.sourceId === 'all' ? [...AWARD_SOURCES] : [input.sourceId], index: 0, units: [], unitIndex: 0, unitSlices: 0, results: [] };
  }
  const key = awardCollectionKey(cp.sources[cp.index]);
  const state = (await host('catalog.workspace', { keys: [key] })).entries?.find((entry: any) => entry.key === key)?.value ?? {};
  const run: Run = { host, input, runId, now, resumable, cp, state };
  if (resumable.cancelling) return cancelSlice(run);
  try { return await unitSlice(run); }
  catch (error) {
    if (isPauseError(error)) {
      await writeState(run, current => ({ ...current, status: 'paused', leaseUntil: null })).catch(() => undefined);
      return { paused: true, checkpoint: cp };
    }
    if ((error as any)?.code !== 'collection_conflict') {
      const failure = errorOf(error);
      await writeState(run, current => ({ ...current, status: 'failed', leaseUntil: null, error: { ...failure, at: now() } })).catch(() => undefined);
    }
    throw error;
  }
}

/** The whole run in this process (tests, hosts without resumable actions). No retries: a temporary failure fails its unit. */
export async function runAwardCollection(host: Host, input: any, runId: string, deps: AwardDeps = {}) {
  const now = deps.now ?? (() => new Date().toISOString());
  let checkpoint: unknown = null;
  for (let step = 1; step <= 10_000; step++) {
    const envelope = await awardsSlice(host, input, runId, { step, checkpoint, attempt: PORTAL_RETRIES, deadlineAt: new Date(Date.parse(now()) + LEASE_MS).toISOString() }, deps);
    if ('paused' in envelope) throw new ZoerPausedError();
    if (envelope.resumable === 'done') return envelope.output as any;
    checkpoint = envelope.checkpoint;
  }
  throw new Error('Award collection did not finish within 10,000 steps.');
}
