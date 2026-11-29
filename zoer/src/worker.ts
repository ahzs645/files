import { migrateCatalog, saveCatalogDocument } from './catalog';
import { scrapeAwardRanges, newAwardRanges, reopenRecentAwards } from './award-ranges';
import { awardRangeCapture, AWARD_DATE_FIELDS } from './award-range-capture';
import { fullScrapeSlice } from './full-scrape';
import { createHostChannel, isPauseError, paused } from './pause';
import { scrapeSample } from './scrape';
import { scrapeTargeted, writeTargetedReceipt } from './targeted-scrape';
import { normalizeContractAwardImportRecord, deduplicateContractAwards, hasMeaningfulContractAwardData } from '../../packages/shared/src/contractAwards';
import { createInterface } from 'node:readline';
import { parseCapture, type PageCapture } from './capture';
import { collectionSlice, runCollection } from './collection-run';
import { awardsSlice, runAwardCollection } from './award-collection';
import { updateProcurementState } from './procurement-state';
import { updateProcurementClassifications } from './procurement-classifications';
import { backfillEnrichment } from './procurement-enrichment';
import { normalizeCatalog } from './catalog-normalize';
import { createRequestPacing, requestDelaySeconds } from './request-pacing';
import { captureMissingDetails } from './missing-details';
import { historicalSlice } from './historical-scrape';
import { BC_BID_DETAIL_TABS } from './detail-policy';
import { refreshPublishers } from './publisher-refresh';
import { sweepPublishers } from './publisher-sweep';

// Zoer runner protocol v1. The distributable has no runtime SDK dependency.
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const iterator = lines[Symbol.asyncIterator]();
// Zoer counts every byte a worker writes (host calls and the answer) against its output limit; slices read this to stop in time.
let written = 0;
const write = (value: unknown) => { const line = `${JSON.stringify(value)}\n`; written += Buffer.byteLength(line); process.stdout.write(line); };
async function read() {
  const line = await iterator.next();
  if (line.done) throw new Error('Zoer closed the worker channel.');
  return JSON.parse(line.value);
}
// A pause request piggybacked on any host response makes later browser/network calls fail with ZOER_PAUSED locally.
const channel = createHostChannel(read, write);
let runId = 'unknown';
let browserTicket: string;
let artifactTicket: string;
let catalogTicket: string;
let networkTicket: string;
let paceCapture: ReturnType<typeof createRequestPacing>;
async function call(method: string, input: unknown) {
  const send = () => channel.request(method, input);
  const response = method === 'browser.capture-url'
    ? await paceCapture((input as { url: string }).url, send) : await send();
  if (response.nextTicket && method.startsWith('browser.')) browserTicket = response.nextTicket;
  if (response.nextTicket && method.startsWith('catalog.')) catalogTicket = response.nextTicket;
  if (response.nextTicket && method === 'network.fetch') networkTicket = response.nextTicket;
  if (response.nextTicket && method === 'artifact.write') artifactTicket = response.nextTicket;
  if (!response.ok) throw channel.failure(response);
  return response.result;
}
try {
  const request = await channel.next();
  if (request.protocolVersion !== '1' || request.kind !== 'integration-action' || typeof request.run?.id !== 'string') throw new Error('Invalid Zoer worker request.');
  runId = request.run.id;
  paceCapture = createRequestPacing({ config: request.config, paused: channel.pauseRequested });
  // Zoer re-runs a step paused for an update with the same input; `resumeCheckpoint` (value or null) marks it.
  const resumedFromPause = request.resumeCheckpoint !== undefined || process.env.ZOER_RESUMED_FROM_PAUSE === '1';
  const artifact = request.grants.artifacts?.find((grant: any) => grant.alias === 'output' && grant.access === 'write');
  if (!artifact?.ticket) throw new Error('Zoer did not grant output artifact storage.');
  artifactTicket = artifact.ticket;
  browserTicket = request.grants?.browser?.ticket;
  catalogTicket = request.grants?.catalog?.ticket;
  networkTicket = request.grants?.network?.ticket;
  const catalogCall = (method: string, input: any) => call(method, { ...input, ticket: catalogTicket });
  const save = async (document: any) => {
    if (!catalogTicket) throw new Error('Update Zoer to use the unified database plugin.');
    for (let attempt=0;attempt<4;attempt++) {
      try { return await saveCatalogDocument(catalogCall, document, runId); }
      catch(error) { if((error as Error).message!=='Catalog changed; retry transaction.' || attempt===3) throw error; }
    }
    throw new Error('Could not save database transaction.');
  };
  if (request.action.id === 'procurement.collect') {
    if (!catalogTicket || !networkTicket) throw new Error('Procurement collection requires catalog and network grants.');
    const collectCall = (method: string, input: any) => method === 'network.fetch'
      ? call(method, { ...input, ticket: networkTicket }) : catalogCall(method, input);
    // Zoer runs collection as a resumable action (one portal or CanadaBuys pass per slice); a host without that runs it whole.
    const output = request.resumable ? await collectionSlice(collectCall, request.action.id, request.input ?? {}, runId, request.resumable)
      : await runCollection(collectCall, request.action.id, request.input ?? {}, runId);
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'awards.collect') {
    if (!catalogTicket || !networkTicket) throw new Error('Award collection requires catalog and network grants.');
    const awardCall = (method: string, input: any) => method === 'network.fetch'
      ? call(method, { ...input, ticket: networkTicket }) : catalogCall(method, input);
    // One CanadaBuys fiscal year or one bids&tenders portal (or part of one) per resumable step.
    const output = request.resumable ? await awardsSlice(awardCall, request.input ?? {}, runId, request.resumable)
      : await runAwardCollection(awardCall, request.input ?? {}, runId);
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (['procurement.publisher.refresh', 'procurement.publisher.sweep'].includes(request.action.id)) {
    if (!catalogTicket || !networkTicket) throw new Error('Publisher refresh needs catalog and network grants.');
    const publisherCall = (method: string, input: any) => method === 'network.fetch'
      ? call(method, { ...input, ticket: networkTicket }) : catalogCall(method, input);
    const output = request.action.id === 'procurement.publisher.refresh'
      ? await refreshPublishers(publisherCall, request.input.recordId, runId)
      : await sweepPublishers(publisherCall, request.input ?? {}, runId, request.resumable);
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'procurement.collect.browser') {
    if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
    if (!catalogTicket) throw new Error('Browser collection requires an existing catalog grant.');
    // `settle`: Zoer lets the page finish loading on its own (a check that clears itself, a list drawn by script)
    // and reports the HTTP status. Nothing on the page is clicked. Older Zoer ignores it and returns the loaded page.
    const capture = (url: string) => call('browser.capture-url', { ticket: browserTicket, url, settle: true });
    const output = request.resumable ? await collectionSlice(catalogCall, request.action.id, request.input ?? {}, runId, request.resumable, { capture })
      : await runCollection(catalogCall, request.action.id, request.input ?? {}, runId, { capture });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'procurement.classifications') {
    if (!catalogTicket) throw new Error('Procurement classification mapping requires an existing catalog grant.');
    write({ protocolVersion: '1', runId, ok: true, output: await updateProcurementClassifications(catalogCall, request.input ?? {}, runId) });
  } else if (request.action.id === 'procurement.enrich') {
    if (!catalogTicket) throw new Error('Tagging places requires an existing catalog grant.');
    write({ protocolVersion: '1', runId, ok: true, output: await backfillEnrichment(catalogCall, request.input ?? {}, runId) });
  } else if (request.action.id === 'catalog.normalize') {
    if (!catalogTicket) throw new Error('Cleaning up saved notices requires an existing catalog grant.');
    write({ protocolVersion: '1', runId, ok: true, output: await normalizeCatalog(catalogCall, request.input ?? {}, runId) });
  } else if (request.action.id === 'procurement.state') {
    if (!catalogTicket) throw new Error('Procurement state requires an existing catalog grant.');
    write({ protocolVersion: '1', runId, ok: true, output: await updateProcurementState(catalogCall, request.input ?? {}, runId) });
  } else if (request.action.id === 'catalog.migrate') {
    if (!catalogTicket) throw new Error('Update Zoer before migrating.');
    write({ protocolVersion:'1',runId,ok:true,output:await migrateCatalog(catalogCall) });
  } else if (request.action.id === 'stars.set') {
    const { entity, key, starred } = request.input ?? {};
    if (!['opportunity', 'award'].includes(entity) || typeof key !== 'string' || !key || key.length > 100000 || typeof starred !== 'boolean') throw new Error('Invalid star preference.');
    const artifactId = await save({ version: 1, kind: 'star', entity, key, starred });
    write({ protocolVersion: '1', runId, ok: true, output: { artifactId } });
  } else if (request.action.id === 'awards.history') {
    if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
    const recent = request.input?.mode === 'recent';
    const window = request.input?.window;
    if (window && (recent || request.input?.resume)) throw new Error('An award window uses the saved history checkpoint.');
    const checkpointKey = recent ? 'checkpoint:awards:recent' : 'checkpoint:awards';
    const state = await catalogCall('catalog.workspace', { keys: [checkpointKey] });
    const previous = state.entries.find((entry: any) => entry.key === checkpointKey)?.value;
    // Zoer's stored pause checkpoint wins over an operator resume; both carry dated ranges.
    const supplied = request.resumeCheckpoint ?? request.input?.resume;
    // A resumed run (resumeCheckpoint null after a hard stop) or a re-run of the same run continues its saved ranges.
    const ownProgress = previous?.version === 2 && !previous.complete && (resumedFromPause || previous.runId === runId);
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.parse(today + 'T00:00:00Z') - 30 * 86400000).toISOString().slice(0, 10);
    // Old page-number checkpoints cannot prove coverage of any date range.
    // Retain them for reference, and merge records from the bounded backfill.
    // A new history run (not a window, an operator resume or this run's own interrupted progress) first
    // rechecks the last 30 days of award dates, then continues the saved backfill.
    const resume = !window && supplied?.version === 2 ? supplied : ownProgress ? previous
      : !recent && previous?.version === 2 ? (window ? previous : reopenRecentAwards(previous, today))
      : recent ? newAwardRanges(from, today) : newAwardRanges();
    let archiveLegacy = !recent && previous && previous.version !== 2 ? previous : undefined;
    const output = await scrapeAwardRanges(awardRangeCapture(options => call('browser.capture-url', { ...options, ticket: browserTicket }), AWARD_DATE_FIELDS), async document => {
      const id = await save({ ...document, checkpointKey, ...(archiveLegacy ? { legacyCheckpoint: archiveLegacy } : {}) });
      archiveLegacy = undefined;
      return id;
    }, resume, { window });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'awards.import') {
    if (!Array.isArray(request.input?.records) || request.input.records.length > 200) throw new Error('Import at most 200 award rows per batch.');
    const records = deduplicateContractAwards(request.input.records.map((value: any) => {
      const row = { ...normalizeContractAwardImportRecord(value), ...(typeof value?.starred === 'boolean' ? {starred:value.starred}:{}), ...(typeof value?.sourceUrl === 'string' ? {sourceUrl:value.sourceUrl}:{}) };
      if (!hasMeaningfulContractAwardData(row)) throw new Error('Award row has no meaningful data.');
      return row;
    }));
    const artifactId = await save({ version: 1, kind: 'awards', records, fileName: request.input.fileName, capturedAt: new Date().toISOString() });
    write({ protocolVersion: '1', runId, ok: true, output: { artifactId, count: records.length } });
  } else if (request.action.id === 'opportunities.import') {
    const input=request.input?.records;
    if(!Array.isArray(input)||input.length>100)throw new Error('Import at most 100 opportunities per batch.');
    const records=input.map((row:any)=>{
      const sourceKey=row?.sourceKey??row?.processId;
      if(typeof sourceKey!=='string'||!sourceKey||sourceKey.length>100000||typeof row?.description!=='string'||row.description.length>20000)throw new Error('Opportunity needs a sourceKey and description.');
      for(const field of ['detailFields','attachments','addenda'])if(row[field]!=null&&!Array.isArray(row[field]))throw new Error('Invalid opportunity '+field);
      return {...row,sourceKey,processId:row.processId??sourceKey,detailFields:row.detailFields??[],attachments:row.attachments??[],addenda:row.addenda??[]};
    });
    const artifactId=await save({version:1,kind:'listing',records,fileName:request.input.fileName});
    write({protocolVersion:'1',runId,ok:true,output:{artifactId,count:records.length}});
  } else if (request.action.id === 'scrape.historical') {
    if (!browserTicket || !catalogTicket || !request.resumable) throw new Error('Historical collection needs an agent-allowed browser, existing catalog and resumable host.');
    const output = await historicalSlice(catalogCall, options => call('browser.capture-url', { ...options, ticket: browserTicket }), save, request.input, runId, request.resumable, { delaySeconds: requestDelaySeconds(request.config), paused: channel.pauseRequested });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'scrape.full') {
    if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
    if (!catalogTicket || !request.resumable) throw new Error('Full collection needs the existing catalog and a Zoer version that runs resumable actions.');
    // One bounded slice per worker; progress is committed to the catalog with the records it covers.
    const output = await fullScrapeSlice(catalogCall, (url, pageNumber) => call('browser.capture-url', { ticket: browserTicket, url, pageNumber, ...(pageNumber ? {} : { readTabs: BC_BID_DETAIL_TABS }) }),
      save, request.input, runId, request.resumable, { delaySeconds: requestDelaySeconds(request.config), paused: channel.pauseRequested, bytesWritten: () => written });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'scrape.details') {
    if (!browserTicket || !catalogTicket) throw new Error('Select an agent-allowed saved browser and an existing catalog.');
    const output = await captureMissingDetails(request.input, {
      read: ids => catalogCall('catalog.read', { ids }),
      list: after => catalogCall('catalog.read', { kind: 'opportunity', after, limit: 200 }),
      capture: url => call('browser.capture-url', { ticket: browserTicket, url, readTabs: BC_BID_DETAIL_TABS }),
      save,
    }, { paused: channel.pauseRequested });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'scrape.targeted') {
    if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
    if (!catalogTicket) throw new Error('Update Zoer to use the unified database plugin.');
    const output = await scrapeTargeted({ capture: options => call('browser.capture-url', { ...options, ticket: browserTicket }) }, {
      save,
      existing: async keys => new Map((await catalogCall('catalog.read', { ids: keys.map(key => 'opportunity:' + key) })).records.map((row: any) => [row.data.sourceKey, row.data])),
      receipt: value => writeTargetedReceipt(catalogCall, value),
    }, request.input ?? {}, { runId, resume: request.resumeCheckpoint ?? undefined });
    write({ protocolVersion: '1', runId, ok: true, output });
  } else if (request.action.id === 'scrape.sample') {
    if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
    const output = await scrapeSample({ captureUrl: url => call('browser.capture-url', { ticket: browserTicket, url,
      ...(/\/process_manage_extranet\/\d+$/.test(url) ? { readTabs: BC_BID_DETAIL_TABS } : {}) }) }, save, request.input?.detailLimit ?? 3);
    write({ protocolVersion: '1', runId, ok: true, output });
  } else {
  const kind = request.action?.id === 'listing.capture' ? 'listing' : request.action?.id === 'detail.capture' ? 'detail' : null;
  if (!kind) throw new Error('Unsupported BC Bid action.');
  if (!browserTicket) throw new Error('Select a saved Zoer browser profile and allow agents to use it. Zoer starts a stopped profile when this action needs it.');
  const page = await call('browser.read-page', { ticket: request.grants.browser.ticket }) as PageCapture;
  const captured = parseCapture(page, kind);
  const stored = { id: await save(captured.document) };
  write({ protocolVersion: '1', runId, ok: true, output: { rows: captured.rows, artifactId: stored.id, sourceUrl: page.url, capturedAt: page.capturedAt, scope: 'current-page' } });
  }
} catch (error) {
  // A pause is never a failure: actions without their own checkpoint re-run safely (upserts) on resume.
  if (isPauseError(error)) write({ protocolVersion: '1', runId, ok: true, output: paused(null) });
  else write({ protocolVersion: '1', runId, ok: false, error: { code: 'capture_failed', message: error instanceof Error ? error.message : 'BC Bid capture failed.' } });
  // A resumable slice that fails here fails the run; temporary source failures were already returned as `retry`.
} finally {
  lines.close();
}
