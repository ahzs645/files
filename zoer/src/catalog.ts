import { filterReferenceRecords, sourceMetadata } from './source-metadata';
import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { publicationBuyerMetadata } from './publication-metadata';
import { buildModel, type SavedDocument } from '../dashboard/model';
import { enrichNotice } from '../dashboard/procurement/enrich';
import { classifyCatalogRecords } from './taxonomy';
import { listingDetailRefresh } from './detail-policy';
import { applyDetailSaved, applyListingPage, FULL_KEY, FULL_QUEUE_KEY, passEntries, passRunEntry, readState } from './full-pass';
import { delistedAttachments } from './attachments';
import { buildContractAwardImportKey, buildLegacyContractAwardImportKey, buildContractAwardSearchText, contractAwardIdentity, deduplicateContractAwards, normalizeContractAwardImportRecord, parseContractAwardMoney, reconcileContractAwardIdentity } from '../../packages/shared/src/contractAwards';
import type { ContractAwardImportRecord } from '../../packages/shared/src/types';

type Host = (method: string, input: any) => Promise<any>;
type AwardInventory = { revision: number; byIdentity: Map<string, Set<string>>; byId: Map<string, string> };
// A worker keeps the same host channel for the whole action. Reuse its complete
// identity index across captured pages, but invalidate on any outside revision.
const awardInventories = new WeakMap<Host, AwardInventory>();
function indexAward(inventory: AwardInventory, id: string, data: any) {
  const prior = inventory.byId.get(id);
  if (prior) inventory.byIdentity.get(prior)?.delete(id);
  inventory.byId.delete(id);
  const identity = contractAwardIdentity(data);
  if (identity.status === 'legacy_unresolved') return;
  inventory.byId.set(id, identity.key);
  if (!inventory.byIdentity.has(identity.key)) inventory.byIdentity.set(identity.key, new Set());
  inventory.byIdentity.get(identity.key)!.add(id);
}
type CatalogAwardInput = ContractAwardImportRecord & { sourceUrl?: string | null; starred?: boolean };
type SavedAward = CatalogAwardInput & {
  importKey: string;
  _id?: string;
  _creationTime?: number;
  sourceFileName?: string;
  createdAt?: number;
  updatedAt?: number;
};
function awardFacts(row: ContractAwardImportRecord) {
  const { sourceId, sourceAwardId: _sourceAwardId, ...facts } = normalizeContractAwardImportRecord(row);
  return JSON.stringify({ sourceId: (sourceId ?? 'bc-bid').toLowerCase(), ...facts });
}
function reconcilePublicAward(row: ContractAwardImportRecord, existing: SavedAward[], allowLegacy: boolean) {
  const identity = contractAwardIdentity(row);
  const identified = existing.filter(item => item.sourceAwardId && contractAwardIdentity(item).key === identity.key);
  // Two migrated awards can share a legacy key while naming different suppliers
  // in the address field. Adopt an old row only when its saved facts identify it.
  const matches = identified.length || !allowLegacy ? identified : existing.filter(item =>
    !item.sourceAwardId && awardFacts(item) === awardFacts(row));
  if (matches.length > 1) throw new Error('Public award matches multiple saved records; reconcile their identities before importing.');
  const previous = matches[0];
  return { importKey: previous?.importKey ?? identity.key, previous, identity };
}
const defaults = { descriptionText: '', detailFields: [], attachments: [], addenda: [], commodities: [], searchText: '' };
export const catalogRow = (kind: 'award' | 'opportunity', row: any) => ({ id: kind + ':' + (kind === 'award' ? row.importKey : row.sourceKey), kind, title: kind === 'award' ? row.opportunityDescription : row.description,
  data: { ...row, ...publicationBuyerMetadata(kind, row), ...(kind === 'award' ? { attachmentLookup: row.opportunityId ? { kind: 'opportunity', field: 'opportunityId', value: row.opportunityId } : null } : {}) } });
export function metadata(doc: any, record: any) {
  const { records, stateEntries: _stateEntries, ...summary } = doc;
  return { key: 'run:' + record.runId, value: { record, document: { ...summary, knownKeys: doc.knownKeys ?? records?.map((row: any) => row.sourceKey).filter(Boolean), recordsCount: records?.length ?? 0 } } };
}
export async function migrateCatalog(call: Host) {
  if ((await call('catalog.read', { ids: [] })).primary) return { alreadyMigrated: true };
  const documents: SavedDocument[] = [];
  let offset: number | null = 0;
  do { const page = await call('catalog.legacy', { offset }); documents.push(...page.documents); offset = page.next; } while (offset !== null);
  const model = buildModel({ runs: [], artifacts: [] }, documents);
  const byRun = new Map<string, SavedDocument>();
  for (const item of documents) if (item.document.kind === 'scrape' || !byRun.has(item.record.runId)) byRun.set(item.record.runId, item);
  let revision = (await call('catalog.read', { ids: [] })).revision;
  const commit = async (value: any) => { const result=await call('catalog.commit', { revision, migration:true, ...value }); if(result.conflict) throw new Error('Database changed during migration; retry safely.'); revision=result.revision; };
  const rows = [...model.opportunities.map(row => catalogRow('opportunity', row)), ...model.awards.map(row => catalogRow('award', row))];
  // Merge migration rows into the existing catalog; documents/tags/reviews are
  // separate tables and are never replaced by this compatibility migration.
  for (let i = 0; i < rows.length; i += 50) {
    const batch = rows.slice(i, i + 50);
    const old = await call('catalog.read', { ids: batch.map(row => row.id) });
    const previous = new Map(old.records.map((row: any) => [row.id, row.data]));
    await commit({ records: batch.map(row => ({ ...row, data: { ...(previous.get(row.id) as any), ...row.data } })) });
  }
  for (const [runId, history] of model.history) {
    const rows = [...history.values()];
    for (let i = 0; i < rows.length; i += 50) await commit({ history: rows.slice(i, i + 50).map(row => ({ runId, id: row.sourceKey, data: row })) });
  }
  for (const item of byRun.values()) await commit({ entries: [metadata(item.document, item.record)] });
  const full = [...documents].reverse().find(item => item.document.scope === 'all-current-public-opportunities' && item.document.kind === 'scrape');
  if (full) {
    const checkpoint = structuredClone(full.document);
    const completed = new Set(documents.filter(item => item.record.runId === full.record.runId && item.document.kind === 'detail').map(item => item.document.sourceKey));
    const before = checkpoint.pending.length;
    checkpoint.pending = checkpoint.pending.filter((row: any) => !completed.has(row.sourceKey));
    checkpoint.detailsCompleted += before - checkpoint.pending.length;
    await commit({ entries: [{ key: 'checkpoint:full', value: checkpoint }] });
  }
  await commit({ entries: [{ key: 'checkpoint:awards', value: model.awardCheckpoint }], primary: true });
  return { migrated: rows.length, sourceArtifacts: documents.length };
}

/** The full crawl's header and queue, or null when there is no readable version-3 pass. */
export async function readFullState(call: Host) {
  const state = await call('catalog.workspace', { keys: [FULL_KEY, FULL_QUEUE_KEY] });
  const value = (key: string) => state.entries.find((entry: any) => entry.key === key)?.value;
  return readState(value(FULL_KEY), value(FULL_QUEUE_KEY));
}

export async function saveCatalogDocument(call: Host, doc: any, runId: string) {
  let referenceRecords: any[] = [];
  const initial = await call('catalog.read', { ids: [] });
  if (!initial.primary) throw new Error('Open BC Bid to complete its database migration before scraping.');
  const now = new Date().toISOString(), time = Date.parse(now);
  const record = { id: runId, runId, createdAt: now };
  let records: any[] = [], history: any[] = [], entries: any[] = [];
  if (doc.kind === 'star') {
    const id = doc.entity + ':' + doc.key;
    const found = (await call('catalog.read', { ids: [id] })).records[0];
    if (!found) throw new Error('The saved bid no longer exists.');
    records = [{ ...found, data: { ...found.data, starred: doc.starred } }];
  } else if (doc.kind === 'awards') {
    const awardRows = deduplicateContractAwards<CatalogAwardInput>(doc.records);
    const publicHistory = doc.scope === 'public-award-history';
    // Award collectors (`awards.collect`) save rows that carry their own source and award ID, never BC Bid's. Their
    // records are found by identity key alone, so the whole-inventory scan that BC Bid's mutable legacy keys need is skipped.
    const sourceCollection = doc.scope === 'source-collection';
    if (sourceCollection && awardRows.some(row => !row.sourceAwardId || !row.sourceId || row.sourceId.trim().toLowerCase() === 'bc-bid')) throw new Error('Collected awards need a source and a source award ID.');
    const factsCounts = new Map<string, number>();
    const ids = new Set<string>();
    for (const row of awardRows) {
      ids.add('award:' + buildContractAwardImportKey(row));
      ids.add('award:' + buildLegacyContractAwardImportKey(row));
      if (publicHistory && row.sourceAwardId) {
        ids.add('award:' + buildContractAwardImportKey({ ...row, sourceAwardId: undefined }));
        const facts = awardFacts(row);
        factsCounts.set(facts, (factsCounts.get(facts) ?? 0) + 1);
      }
    }
    const previous = new Map<string, SavedAward>();
    // Legacy keys contained mutable facts. Page once over the complete award inventory:
    // exact field lookups miss normalized anchors and can silently omit byte-limited matches.
    // Cache only identity-to-ID references, not complete source records.
    const wanted = new Set(awardRows.map(contractAwardIdentity).filter(identity => identity.status !== 'legacy_unresolved').map(identity => identity.key));
    if (wanted.size && !sourceCollection) {
      let inventory = awardInventories.get(call);
      if (!inventory || inventory.revision !== initial.revision) {
        inventory = { revision: initial.revision, byIdentity: new Map(), byId: new Map() };
        let after = '';
        while (true) {
          const page = await call('catalog.read', { kind: 'award', after, limit: 200 });
          if (page.revision !== initial.revision) throw new Error('Catalog changed; retry transaction.');
          for (const item of page.records) indexAward(inventory, item.id, item.data);
          if (!page.next) break;
          if (typeof page.next !== 'string' || page.next <= after) throw new Error('Award identity inventory did not advance; retry safely.');
          after = page.next;
        }
        awardInventories.set(call, inventory);
      }
      for (const key of wanted) for (const id of inventory.byIdentity.get(key) ?? []) ids.add(id);
    }
    const requestedIds = [...ids];
    for (let offset = 0, size = 200; offset < requestedIds.length;) {
      let page;
      try { page = await call('catalog.read', { ids: requestedIds.slice(offset, offset + size) }); }
      catch (error) {
        if (size <= 1 || !/Record lookup too large/.test(String(error))) throw error;
        size = Math.max(1, Math.floor(size / 2)); continue;
      }
      if (page.revision !== initial.revision) throw new Error('Catalog changed; retry transaction.');
      for (const row of page.records) previous.set(row.id, row.data);
      offset += size;
    }
    const savedAwards = [...previous.values()];
    records = awardRows.map(row => {
      const { importKey, previous: old, identity } = publicHistory && row.sourceAwardId
        ? reconcilePublicAward(row, savedAwards, factsCounts.get(awardFacts(row)) === 1)
        : reconcileContractAwardIdentity(row, savedAwards);
      const contractValueParsed = parseContractAwardMoney(row.contractValueText, { currency: row.currency });
      const sourceRevision = createHash('sha256').update(JSON.stringify(normalizeContractAwardImportRecord(row))).digest('hex');
      const candidate = catalogRow('award', { ...old, ...row, _id: importKey, _creationTime: old?._creationTime ?? time, importKey, identityKey: identity.key, identityStatus: identity.status, identityVersion: identity.version, sourceRevision,
        contractValueParsed, contractValue: contractValueParsed.value, searchText: buildContractAwardSearchText(row), sourceFileName: doc.fileName ?? old?.sourceFileName, sourceUrl: doc.sourceUrl ?? row.sourceUrl ?? old?.sourceUrl ?? null, createdAt: old?.createdAt ?? time, updatedAt: old?.updatedAt ?? time, starred: old?.starred ?? row.starred === true });
      // Do not manufacture a change by replacing updatedAt on every backfill.
      // Canonical JSON also omits undefined properties absent from SQLite JSON.
      if (old && isDeepStrictEqual(JSON.parse(JSON.stringify(candidate.data)), old)) return null;
      candidate.data.updatedAt = time;
      candidate.data.observedAt = typeof doc.capturedAt === 'string' ? doc.capturedAt : now;
      candidate.data.collectionRunId = runId;
      return candidate;
    }).filter(Boolean);
    if (doc.checkpoint) entries.push({ key: doc.checkpointKey === 'checkpoint:awards:recent' ? doc.checkpointKey : 'checkpoint:awards', value: { ...doc.checkpoint, runId } });
    if (doc.legacyCheckpoint) entries.push({ key: 'checkpoint:awards:legacy', value: doc.legacyCheckpoint });
  } else if (doc.kind === 'detail') {
    const found = (await call('catalog.read', doc.scope === 'bcbid-historical' && doc.sourceKey
      ? { ids: ['opportunity:' + doc.sourceKey] }
      : { match: { kind: 'opportunity', field: 'processId', value: doc.record.processId }, limit: 2 })).records;
    if (doc.scope === 'bcbid-historical' && found.some((row: any) => row.kind !== 'opportunity' || row.data.processId !== doc.record.processId)) throw new Error('Historical detail does not match its saved source key.');
    if (found.length !== 1) throw new Error('Detail does not match exactly one saved opportunity.');
    const status = doc.record.detailFields?.find((field: any) => /^status$/i.test(field.label.trim()))?.value?.trim();
    // Place and contacts are re-derived from the merged row: the detail page adds the fields they come from.
    // A re-capture replaces the attachment list with the source's current one; links it no longer shows are kept.
    const delisted = delistedAttachments(found[0].data, doc.record.attachments, typeof doc.capturedAt === 'string' ? doc.capturedAt : now);
    const row = enrichNotice(sourceMetadata({ ...found[0].data, ...doc.record, ...(delisted ? { delistedAttachments: delisted } : {}),
      ...listingDetailRefresh(found[0].data, doc.record, true, doc.detailCaptureVersion),
      ...(status ? { status } : {}), starred: found[0].data.starred, lastRunId: runId }, doc));
    records = [catalogRow('opportunity', row)];
    // A targeted refresh never edits the full crawl's progress; that crawl refetches its own pending details.
    // Any other detail capture (the full crawl itself, `scrape.details`, a sample) marks the notice done in the full
    // crawl's small header; the work list is rewritten only when the header's done log is full.
    if (!['bcbid-targeted', 'bcbid-historical'].includes(doc.scope)) {
      const marked = applyDetailSaved(await readFullState(call), row.sourceKey, doc.fullPass, now);
      if (marked) {
        entries.push(...passEntries(marked.state, marked.queueChanged));
        if (doc.fullPass?.passId === marked.state.pass.passId) entries.push(passRunEntry(marked.state, runId, now));
      }
    }
  } else if (['listing', 'scrape'].includes(doc.kind)) {
    const previous = new Map((await call('catalog.read', { ids: (doc.records ?? []).map((row: any) => 'opportunity:' + row.sourceKey) })).records.map((row: any) => [row.id, row.data]));
    records = (doc.records ?? []).map((row: any) => {
      const old: any = previous.get('opportunity:' + row.sourceKey);
      const detail = old && !row.detailFields?.length ? { descriptionText: old.descriptionText, detailFields: old.detailFields, addenda: old.addenda, attachments: old.attachments,
        // A listing's flattened label cell must not erase the last captured
        // authoritative tables. A subsequent detail capture replaces them.
        ...(old.commodityTablesCaptured || old.commoditySourceProvenance ? { commodities: old.commodities, mainCommodity: old.mainCommodity, commodityTablesCaptured: old.commodityTablesCaptured } : {}) } : {};
      // Persist before the detail queue runs. A cap, skipped detail or failure
      // must remain retryable even after this merge updates the listing values.
      const refresh = listingDetailRefresh(old, row, doc.kind === 'scrape' && Boolean(row.detailFields?.length), doc.detailCaptureVersion);
      const delisted = old && row.detailFields?.length ? delistedAttachments(old, row.attachments, typeof doc.capturedAt === 'string' ? doc.capturedAt : now) : undefined;
      return catalogRow('opportunity', enrichNotice(sourceMetadata({ ...defaults, ...old, ...row, ...detail, ...refresh, ...(delisted ? { delistedAttachments: delisted } : {}),
        starred: old?.starred ?? row.starred === true, lastRunId: runId }, doc)));
    });
    // A full-crawl listing page commits its new identities and evidence with its rows.
    if (doc.fullPass) {
      const state = applyListingPage(await readFullState(call), doc.fullPass, doc.records ?? [], previous, now);
      entries.push(...passEntries(state, true), passRunEntry(state, runId, now));
    }
  } else throw new Error('Unsupported database document.');
  if (doc.kind !== 'star' && records.some(row => row.kind === 'opportunity')) {
    const known = await call('catalog.read', { ids: ['reference-release:BCBID:filters:20261010','reference-release:BCBID:current-types:20261109'] });
    if (known.records.length < 2) { const present=new Set(known.records.map((r:any)=>r.id)); const refs=filterReferenceRecords(); const missing=refs.filter(r=>!present.has(r.id) && !present.has(r.data.releaseId)); if (records.length + missing.length <= 200) records.push(...missing); else referenceRecords=missing; }
  }
  if (doc.historicalCheckpoint) entries.push({ key: 'checkpoint:historical', value: { ...doc.historicalCheckpoint, runId } });
  // A collector's cursor is committed with the records it covers, so a replayed step never skips or double-counts them.
  if (doc.scope === 'source-collection' && Array.isArray(doc.stateEntries)) entries.push(...doc.stateEntries.filter((entry: any) => typeof entry?.key === 'string' && entry.key.startsWith('procurement:awards:')));
  if (doc.historicalReferences) records.push(...doc.historicalReferences);
  if (records.length > 200) throw new Error('Historical reference batch exceeds the catalog limit.');
  if (doc.kind !== 'star') {
    const previous = await call('catalog.workspace', { keys: ['run:' + runId] });
    const existing = previous.entries.find((entry: any) => entry.key === 'run:' + runId);
    // The full crawl keeps its own run summary (counts only), written above with its progress.
    if (!doc.fullPass && (doc.kind === 'scrape' || !existing)) entries.push(metadata(doc, record));
    history = records.filter(row => row.kind === 'opportunity').map(row => ({ runId, id: row.data.sourceKey, data: row.data }));
  }
  // An optimistic revision check prevents concurrent runs from overwriting a
  // newer star or scrape. The caller retries the entire read/merge transaction.
  const classified = doc.kind === 'star' ? { records, links: [] } : await classifyCatalogRecords(call, records);
  // Stage immutable links first. They become current only when the opportunity's
  // fingerprint is published below; interrupted/retried staging is harmless.
  let revision = initial.revision;
  for (let offset = 0; offset < classified.links.length; offset += 200) {
    const receipt = await call('catalog.commit', { revision, records: classified.links.slice(offset, offset + 200) });
    if (receipt.conflict) throw new Error('Catalog changed; retry transaction.');
    revision = receipt.revision;
  }
  if (referenceRecords.length) { const seeded=await call('catalog.commit',{revision,records:referenceRecords}); if(seeded.conflict) throw new Error('Catalog changed; retry transaction.'); revision=seeded.revision; }
  const committed=await call('catalog.commit', { revision, records: classified.records, entries, history });
  if(committed.conflict) throw new Error('Catalog changed; retry transaction.');
  const inventory = awardInventories.get(call);
  if (inventory?.revision === initial.revision) {
    for (const row of classified.records) if (row.kind === 'award') indexAward(inventory, row.id, row.data);
    inventory.revision = committed.revision;
  }
  return 'catalog:' + runId;
}
