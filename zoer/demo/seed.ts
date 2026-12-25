/**
 * Fills a fresh demo catalog with fictional data (fixtures.ts) through the same code paths Zoer uses: catalog
 * commits for records and workspace state, the plugin's own `procurement.state` for pursuits and saved searches,
 * Zoer's procurement pipeline (with the demo model) for extracted fields and requirements, and `procurement.write`
 * for the profile, assessments, decisions and tasks.
 */
import { randomUUID } from 'node:crypto';
import { AWARDS, DEMO_COMPANY, NOTICES, portalUrl, type DemoNotice } from './fixtures';
import { demoGenerate } from './demo-model';
import { textPdf } from './pdf';
import { PLUGIN_ID, type DemoHost, type DemoRun } from './mock-host';
import { COLLECTION_KEY, awardCollectionKey } from '../dashboard/procurement/source-adapters';
import { PURSUITS_KEY } from '../dashboard/procurement/state-contract';

const DAY = 86_400_000;
/** Notices only the latest collection runs saved, so Home has something "new since your last visit". */
const FRESH_KEYS = ['fire-hall-generator', 'fleet-tires'];
const ZONE = 'America/Vancouver';
/** Today's date in Vancouver plus `days`, as YYYY-MM-DD. */
function localDate(now: number, days: number) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now + days * DAY));
}
/** `YYYY-MM-DDTHH:MM:00-08:00` with Vancouver's offset on that day. */
function localInstant(now: number, days: number, time = '14:00') {
  const date = localDate(now, days);
  const probe = new Date(`${date}T12:00:00Z`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'longOffset' }).formatToParts(probe).find(part => part.type === 'timeZoneName')?.value.replace('GMT', '') || '-08:00';
  return `${date}T${time}:00${offset}`;
}
const longDate = (date: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
const sourceKeyOf = (notice: DemoNotice) => notice.source === 'bc-bid' ? `DEMO-${notice.key}` : `${notice.source}:demo:${notice.key}`;
export const noticeId = (notice: DemoNotice) => `opportunity:${sourceKeyOf(notice)}`;

/** `{{close}}`, `{{close+1}}`, `{{close-5}}` → a long date relative to the notice's closing day. */
function fill(text: string, notice: DemoNotice, now: number) {
  return text.replace(/\{\{close([+-]\d+)?\}\}/g, (_, shift) => longDate(localDate(now, (notice.closesIn ?? 0) + Number(shift ?? 0))));
}

function noticeRecord(notice: DemoNotice, now: number) {
  const sourceKey = sourceKeyOf(notice), externalId = `DEMO-${String(NOTICES.indexOf(notice) + 1).padStart(4, '0')}`;
  const closingAt = notice.closesIn === null ? undefined : localInstant(now, notice.closesIn, notice.closesAt);
  const detailUrl = portalUrl(notice.source, `notices/${notice.key}`);
  const attachments = [...(notice.documents ?? []).map(doc => doc.name), ...(notice.missingDocuments ?? [])].map(name => ({ name, url: portalUrl(notice.source, `files/${notice.key}/${encodeURIComponent(name)}`) }));
  const common = {
    sourceKey, processId: sourceKey, opportunityId: notice.source === 'bc-bid' ? externalId : sourceKey, externalId,
    description: notice.title, descriptionText: notice.description, sourceDescriptionText: notice.description,
    issuedBy: notice.buyer, status: notice.status ?? 'Open', type: notice.type, region: notice.region,
    closingDate: closingAt ?? null, ...(closingAt ? { closingAt } : { closingDateRaw: 'To be announced' }),
    publishedAt: localInstant(now, notice.publishedIn, '09:00'), detailUrl, sourceUrl: portalUrl(notice.source, 'notices'),
    commodities: notice.commodities ?? [], attachments, addenda: [], detailFields: [{ label: 'Demo data', value: 'Fictional notice for the local demo' }],
    contacts: notice.contact ? [{ ...notice.contact, source: 'detail-field' }] : [],
    place: { municipality: notice.municipality ?? null, regionalDistrict: notice.regionalDistrict ?? null, method: 'buyer' },
    documentsCount: attachments.length, addendaCount: 0, sourceRetrievedAt: new Date(now - DAY / 4).toISOString(),
    searchText: [notice.title, notice.buyer, notice.description].join(' '), starred: notice.starred === true, demo: true,
  };
  const data = notice.source === 'bc-bid' ? { ...common, issuedFor: notice.buyer, issueDate: localDate(now, notice.publishedIn) }
    : { ...common, sourceId: notice.source, portalId: 'demo' };
  return { id: noticeId(notice), kind: 'opportunity', title: notice.title, data };
}

function awardRecord(award: typeof AWARDS[number], now: number) {
  const importKey = `${award.source}:demo-award:${award.key}`;
  return { id: `award:${importKey}`, kind: 'award', title: award.title, data: {
    importKey, sourceId: award.source, opportunityId: `DEMO-A-${award.key}`, opportunityDescription: award.title, opportunityType: award.type,
    issuingOrganization: award.buyer, issuingLocation: award.region, successfulSupplier: award.supplier, supplierAddress: 'Fictional address, Exampleville',
    contractValue: award.value, contractValueText: `$${award.value.toLocaleString('en-CA')}`, currency: 'CAD', awardDate: localDate(now, award.awardedIn),
    justification: 'Fictional award for the local demo.', sourceUrl: portalUrl(award.source, `awards/${award.key}`), sourceFileName: 'demo-awards.csv', demo: true,
  } };
}

async function commit(host: DemoHost, input: Record<string, unknown>) {
  const { revision } = host.store.workspaceRead({ ids: [] });
  return host.store.commit({ revision, ...input });
}

export async function seedDemo(host: DemoHost, now = Date.now()) {
  const store = host.store;
  const notices = NOTICES.map(notice => noticeRecord(notice, now)), awards = AWARDS.map(award => awardRecord(award, now));
  // `primary` marks the catalog as set up (the workspace otherwise offers database setup).
  await commit(host, { primary: true, records: notices });
  await commit(host, { records: awards });

  // Saved documents: content-addressed PDF bytes plus their extracted text, as Zoer's downloads store them.
  const insert = store.db.query("INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const notice of NOTICES) for (const doc of notice.documents ?? []) {
    const text = fill(doc.text, notice, now), bytes = Buffer.from(textPdf(text)), hash = store.saveDocument(bytes);
    const url = portalUrl(notice.source, `files/${notice.key}/${encodeURIComponent(doc.name)}`);
    insert.run(randomUUID(), noticeId(notice), url, doc.name, 'application/pdf', hash, hash, text, 'downloaded', null, new Date(now - DAY / 2).toISOString(), bytes.length);
  }
  for (const notice of NOTICES) for (const name of notice.missingDocuments ?? []) {
    store.db.query("INSERT INTO documents(id,record_id,url,name,status,error,updated_at) VALUES(?,?,?,?,'failed',?,?)")
      .run(randomUUID(), noticeId(notice), portalUrl(notice.source, `files/${notice.key}/${encodeURIComponent(name)}`), name, 'Demo: this file was never downloaded (fictional failure).', new Date(now - DAY / 2).toISOString());
  }

  // Review workspace: migrations, then the real pipeline with the deterministic demo model.
  await host.runAction('procurement.workspace', {});
  const pipeline = async (stage: 'triage' | 'extract', recordIds: string[]) => {
    if (!recordIds.length) return;
    const runId = randomUUID();
    await host.modules.runProcurementPipeline({
      identity: { pluginId: PLUGIN_ID, actionId: 'procurement.pipeline', runId },
      value: { recordIds, stage },
      action: { id: 'procurement.pipeline', execution: { handler: 'procurement.pipeline.v1' }, resourceLimits: {} },
      resources: { model: { profileId: 'demo-model' } },
      dependencies: {
        requireModel: async () => ({ id: 'demo-model', name: 'Demo model (no AI)', model: 'demo-model', baseUrl: 'http://127.0.0.1/demo' }),
        assertModelEndpoint: async () => undefined,
        generate: async (_profile: unknown, request: { prompt: string }) => demoGenerate(request.prompt),
      },
    }, { catalog: () => store, authorize: async () => true, usage: async () => [] });
    host.addRun({ id: runId, actionId: 'procurement.pipeline', input: { recordIds, stage }, output: { demo: true }, createdAt: new Date(now - DAY / 3).toISOString(), completedAt: new Date(now - DAY / 3 + 60_000).toISOString() });
  };
  await pipeline('triage', NOTICES.filter(notice => notice.triage).map(noticeId));
  await pipeline('extract', NOTICES.filter(notice => notice.extract).map(noticeId));

  // One published company profile, then assessments against it.
  const write = (op: Record<string, unknown>) => host.runAction('procurement.write', op).then(run => run.output as any);
  const draft = {
    schemaVersion: 1, scenario: 'team', team: [{ name: 'Alex Sample', role: 'Operations lead' }, { name: 'Jordan Example', role: 'Estimator' }], partners: [],
    serviceLines: ['Janitorial and facility cleaning', 'Minor building repairs', 'Snow removal'], exclusions: ['Large civil construction'], excludedKeywords: ['dredging'],
    geography: ['Example City', 'Exampleville', 'Sample Valley Regional District'],
    evidence: [
      { id: 'ev-wsbc', capability: 'WorkSafeBC clearance letter', kind: 'credential', holder: DEMO_COMPANY, verification: 'reviewed', verifiedAt: localDate(now, -20), expiresAt: localDate(now, 70), sourceRef: 'Fictional shared drive / Compliance', limit: null, currency: null },
      { id: 'ev-cgl', capability: 'Commercial general liability', kind: 'insurance', holder: DEMO_COMPANY, verification: 'reviewed', verifiedAt: localDate(now, -60), expiresAt: localDate(now, 200), sourceRef: 'Fictional insurance certificate', limit: 3000000, currency: 'CAD' },
      { id: 'ev-ref-clinic', capability: 'Clinic cleaning reference (fictional client)', kind: 'reference', holder: DEMO_COMPANY, verification: 'self_declared', verifiedAt: null, expiresAt: null, sourceRef: null, limit: null, currency: null },
    ],
    capacity: [{ from: localDate(now, 0), to: localDate(now, 60), hours: 320 }], responseHours: 24,
    commercial: { origin: 'internal_policy', currency: 'CAD', rateBasis: 'hourly', rateLow: 45, rateHigh: 70, minContractValue: 25000, maxContractValue: 900000, notes: 'Fictional pricing policy.' },
  };
  const saved = await write({ op: 'profile.save', name: DEMO_COMPANY, draft, expectedVersion: 0 });
  const published = await write({ op: 'profile.publish', profileId: saved.profileId, expectedVersion: saved.version });
  const assessed: Record<string, string> = {};
  for (const notice of NOTICES.filter(item => item.extract || item.triage)) {
    const result = await write({ op: 'assess', recordId: noticeId(notice), profileVersionId: published.profileVersionId });
    assessed[notice.key] = result.assessmentId;
  }
  const byKey = (key: string) => NOTICES.find(notice => notice.key === key)!;
  await write({ op: 'decision.record', recordId: noticeId(byKey('janitorial-2027')), assessmentId: assessed['janitorial-2027'] ?? null, decision: 'pursue', note: 'Fits our clinic cleaning work; references are ready. (Demo decision.)' });
  await write({ op: 'decision.record', recordId: noticeId(byKey('network-refresh')), assessmentId: assessed['network-refresh'] ?? null, decision: 'no_bid', note: 'Network hardware is outside our service lines. (Demo decision.)' });
  await write({ op: 'task.create', recordId: noticeId(byKey('janitorial-2027')), title: 'Collect three clinic references', kind: 'acquire_evidence', owner: 'Alex Sample', dueAt: localDate(now, 2), expectedVersion: 0 });
  await write({ op: 'task.create', recordId: noticeId(byKey('water-main-phase-2')), title: 'Confirm the questions deadline with the buyer', kind: 'resolve_gap', dueAt: localDate(now, 1), expectedVersion: 0 });

  // Pursuits and a saved search through the plugin's own procurement.state code.
  const pursue = (key: string, stage: string, notes: string) => {
    const notice = byKey(key);
    return host.runAction('procurement.state', { operation: 'pursuit.upsert', expectedVersion: 0, recordId: noticeId(notice), sourceId: notice.source, stage, notes });
  };
  await pursue('janitorial-2027', 'Preparing', 'Demo pursuit: proposal draft in progress.');
  await pursue('water-main-phase-2', 'Reviewing', 'Demo pursuit: check the drawings once they are posted.');
  await pursue('transit-shelters', 'Watching', '');
  await pursue('paving-2026', 'Closed', 'Demo pursuit: did not bid.');
  await host.runAction('procurement.state', { operation: 'search.upsert', expectedVersion: 0, id: 'demo-cleaning', name: 'Cleaning work near Example City', filters: { source: 'all', kind: 'opportunity', search: 'clean', region: '', category: '', buyer: '', supplier: '', deadline: 'all', shortlist: false } });
  await host.runAction('procurement.state', { operation: 'hidden.set', recordIds: [noticeId(byKey('boat-launch'))], hidden: true });
  if (!host.store.workspaceState({ keys: [PURSUITS_KEY] }).entries.length) throw new Error('Demo seed: pursuits were not saved.');

  // Collection history: what each source's last collection did (shapes from zoer/src/connectors/CONNECTORS.md).
  const at = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
  const collection = (sourceId: string, status: string, hoursAgo: number, portals: Record<string, unknown>, error: unknown = null) =>
    ({ key: `procurement:source:${sourceId}:collection`, value: { version: 1, sourceId, status, ownerRunId: null, leaseUntil: null, lastAttemptedAt: at(hoursAgo), lastSuccessAt: status === 'complete' ? at(hoursAgo) : at(hoursAgo + 24), error, portals } });
  await commit(host, { entries: [
    collection('bidsandtenders', 'complete', 5, { demo: { status: 'complete', retrievedAt: at(5), recordCount: NOTICES.filter(n => n.source === 'bidsandtenders').length, lastSuccessAt: at(5) } }),
    collection('municipal-sites', 'incomplete', 7, { demo: { status: 'complete', retrievedAt: at(7), recordCount: NOTICES.filter(n => n.source === 'municipal-sites').length, lastSuccessAt: at(7) }, 'demo-parks': { status: 'failed', retrievedAt: at(7), recordCount: 0, error: { code: 'http_503', message: 'Demo: the fictional parks board site answered 503.' } } }, { code: 'portal_failed', message: 'One demo portal failed.', at: at(7) }),
    // Award collection (`awards.collect`, zoer/src/award-collection.ts): one source read, one part-failed, one never run.
    { key: awardCollectionKey('canadabuys'), value: { version: 1, sourceId: 'canadabuys', status: 'complete', ownerRunId: null, leaseUntil: null, lastAttemptedAt: at(50), lastSuccessAt: at(50), error: null, units: { 'demo-year': { status: 'complete', lastSuccessAt: at(50) } } } },
    { key: awardCollectionKey('bidsandtenders'), value: { version: 1, sourceId: 'bidsandtenders', status: 'incomplete', ownerRunId: null, leaseUntil: null, lastAttemptedAt: at(50), lastSuccessAt: at(218), error: { code: 'source_http_error', message: '1 of 2 portal(s) incomplete or failed: Demo portal awarded search returned HTTP 503. Saved records are kept.', at: at(50) },
      units: { demo: { status: 'complete', lastSuccessAt: at(50) }, 'demo-parks': { status: 'failed', lastSuccessAt: at(218) } } } },
    { key: COLLECTION_KEY, value: { version: 1, sourceId: 'canadabuys', status: 'complete', ownerRunId: null, leaseUntil: null, lastAttemptedAt: at(3), lastSuccessAt: at(3), error: null } },
  ] });
  const finished = (actionId: string, hoursAgo: number, input: unknown, status = 'succeeded', error: string | null = null) =>
    host.addRun({ actionId, input, status, error, createdAt: at(hoursAgo), completedAt: at(hoursAgo - 0.2), output: { demo: true } });
  // An older collection per source saved most notices; the latest runs first saved FRESH_KEYS, which Home lists as
  // "New since your last visit" (record_history rows tie each notice to the runs that saved it, keyed by sourceKey).
  const earlier = new Map(['bc-bid', 'bidsandtenders', 'municipal-sites', 'canadabuys'].map(sourceId =>
    [sourceId, finished(sourceId === 'bc-bid' ? 'scrape.full' : 'procurement.collect', 74, sourceId === 'bc-bid' ? {} : { sourceId })] as const));
  const latest = new Map<string, DemoRun>([
    ['municipal-sites', finished('procurement.collect', 7, { sourceId: 'municipal-sites' }, 'failed', 'Demo: one fictional portal answered 503; the other portals were saved.')],
    ['bidsandtenders', finished('procurement.collect', 5, { sourceId: 'bidsandtenders' })],
    ['canadabuys', finished('procurement.collect', 3, { sourceId: 'canadabuys' })],
    ['bc-bid', finished('scrape.full', 26, {})],
  ]);
  const history = NOTICES.flatMap(notice => {
    const data = { sourceKey: sourceKeyOf(notice), title: notice.title };
    const runs = FRESH_KEYS.includes(notice.key) ? [latest.get(notice.source)!] : [earlier.get(notice.source)!, latest.get(notice.source)!];
    return runs.map(run => ({ runId: run.id, id: data.sourceKey, data }));
  });
  await commit(host, { history });
  finished('documents.download.queue', 20, { scope: 'open' });
  host.runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { notices: notices.length, awards: awards.length, profileVersionId: published.profileVersionId as string };
}
