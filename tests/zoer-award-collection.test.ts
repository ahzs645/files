import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { awardsSlice, runAwardCollection, STEP_REQUESTS, type AwardCheckpoint } from '../zoer/src/award-collection';
import { BIDSANDTENDERS_PORTALS } from '../zoer/dashboard/procurement/portals';
import { AWARD_SITE_PORTALS } from '../zoer/src/award-sources/municipal-sites';
import { awardCollectionKey } from '../zoer/dashboard/procurement/source-adapters';
import manifest from '../zoer/manifest.json';

const cb = (name: string) => readFileSync(new URL(`./fixtures/canadabuys-awards/${name}`, import.meta.url), 'utf8');
const bt = (name: string) => readFileSync(new URL(`./fixtures/bidsandtenders/${name}`, import.meta.url), 'utf8');
const b64 = (text: string) => Buffer.from(text).toString('base64');
const AN_URL = 'https://canadabuys.canada.ca/opendata/pub/2026-2027-awardNotice-avisAttribution.csv';
const CH_URL = 'https://canadabuys.canada.ca/opendata/pub/2026-2027-contractHistory-contratsOctroyes.csv';
const CB_KEY = awardCollectionKey('canadabuys'), BT_KEY = awardCollectionKey('bidsandtenders');
const t0 = '2026-11-28T18:00:00.000Z';
const clock = (start = t0, stepMs = 1000) => { let at = Date.parse(start); return () => new Date(at += stepMs).toISOString(); };
const AWARDED_DETAIL = bt('nanaimo-awarded-detail.html');
const HOME = bt('nanaimo-home.html');

/** A synthetic awarded listing of `count` notices (ids 00000000-…-000000000001 …), newest closing first. */
function listing(count: number, total = count) {
  const base = JSON.parse(bt('nanaimo-Awarded.json')).data[0];
  return Array.from({ length: count }, (_, i) => ({ ...base, Id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`, Title: `${9000 + i} - Notice ${i + 1}` })).slice(0, total);
}

/** The Zoer catalog and the two sites behind one host function. */
function stack() {
  let revision = 1;
  const records = new Map<string, any>([['award:bc-bid-1', { id: 'award:bc-bid-1', kind: 'award', title: 'BC Bid award', data: { importKey: 'bc-bid-1', opportunityDescription: 'BC Bid award', starred: true } }]]);
  const states = new Map<string, any>(), requests: any[] = [], commits: any[] = [];
  const mock = {
    records, states, requests, commits,
    files: { [AN_URL]: cb('awardNotice-2026-2027.csv'), [CH_URL]: cb('contractHistory-2026-2027.csv') } as Record<string, string | number>,
    /** HEAD content-length override per URL. */
    lengths: {} as Record<string, number>,
    /** Zoer before 2026-12 refuses the Range header; `etag` changes when the source replaces a file. */
    ranges: true, etag: 'v1',
    awarded: listing(5) as any[],
    /** Detail page status per notice id (default 200 with the awarded fixture). */
    detail: {} as Record<string, number>,
    host: async (method: string, input: any): Promise<any> => {
      if (method === 'network.fetch') {
        requests.push(input);
        const url = new URL(input.url);
        if (url.hostname === 'canadabuys.canada.ca') {
          const file = mock.files[input.url];
          if (typeof file === 'number' || file === undefined) return { status: typeof file === 'number' ? file : 404, headers: {}, bodyBase64: '' };
          const length = mock.lengths[input.url] ?? Buffer.byteLength(file), headers = { 'last-modified': 'Sat, 28 Nov 2026 15:01:50 GMT', etag: mock.etag };
          if (input.method === 'HEAD') return { status: 200, headers: { 'content-length': String(length), etag: mock.etag }, bodyBase64: '' };
          if (input.headers.range) {
            if (!mock.ranges) throw new Error('Network header range is denied.');
            const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(input.headers.range)!.map(Number), bytes = Buffer.from(file);
            return { status: 206, headers: { ...headers, 'content-range': `bytes ${from}-${to}/${bytes.length}` }, bodyBase64: bytes.subarray(from, to + 1).toString('base64') };
          }
          if (Buffer.byteLength(file) > 20 * 1024 * 1024) throw new Error('Network response exceeded its size limit.');
          return { status: 200, headers, bodyBase64: b64(file) };
        }
        if (!url.hostname.endsWith('.bidsandtenders.ca')) throw new Error('Network target is not in the plugin HTTPS allowlist.');
        expect(input.headers['user-agent']).toBeUndefined();
        if (url.pathname.endsWith('/Home/BidsHomepage')) return { status: 200, headers: {}, bodyBase64: b64(HOME) };
        if (url.pathname.includes('/Tender/Search/')) {
          expect(input).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
          expect(url.searchParams.get('status')).toBe('Awarded');
          const start = Number(url.searchParams.get('start')), limit = Number(url.searchParams.get('limit'));
          return { status: 200, headers: {}, bodyBase64: b64(JSON.stringify({ success: true, total: mock.awarded.length, data: mock.awarded.slice(start, start + limit) })) };
        }
        const id = /\/Tender\/Detail\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
        if (id) { const status = mock.detail[id] ?? 200; return { status, headers: {}, bodyBase64: status === 200 ? b64(AWARDED_DETAIL) : '' }; }
        return { status: 404, headers: {}, bodyBase64: '' };
      }
      if (method === 'catalog.read') {
        if (input.revision !== undefined && input.revision !== revision) throw Error('Catalog changed; reload the snapshot.');
        if (input.kind) throw Error('Award collectors must not page the whole award inventory.');
        return { primary: true, revision, records: (input.ids ?? []).map((id: string) => records.get(id)).filter(Boolean).map((row: any) => structuredClone(row)) };
      }
      if (method === 'catalog.workspace') return { revision, entries: [...states].filter(([key]) => input.keys.includes(key)).map(([key, value]) => ({ key, value: structuredClone(value) })) };
      if (method === 'catalog.commit') {
        if (input.revision !== revision) return { conflict: true };
        for (const row of input.records ?? []) records.set(row.id, structuredClone(row));
        for (const entry of input.entries ?? []) states.set(entry.key, structuredClone(entry.value));
        commits.push(structuredClone(input)); return { revision: ++revision };
      }
      throw Error('Unexpected method ' + method);
    },
  };
  return mock;
}
const awards = (db: ReturnType<typeof stack>, sourceId: string) => [...db.records.values()].filter(row => row.kind === 'award' && row.data.sourceId === sourceId);
const recordCommits = (db: ReturnType<typeof stack>) => db.commits.filter(commit => commit.records?.length);

describe('awards.collect: CanadaBuys', () => {
  it('saves BC-relevant awards of the current fiscal year from both files, with their term, and records the receipt', async () => {
    const db = stack(), before = structuredClone(db.records.get('award:bc-bid-1'));
    const output = await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() });
    expect(output).toMatchObject({ sourceId: 'canadabuys', status: 'complete', sources: [{ sourceId: 'canadabuys', outcome: 'complete', units: { total: 1, complete: 1 } }] });
    expect(output).not.toHaveProperty('failed');
    expect(db.requests.map(request => `${request.method} ${request.url}`)).toEqual([`HEAD ${AN_URL}`, `GET ${AN_URL}`, `HEAD ${CH_URL}`, `GET ${CH_URL}`]);
    const saved = awards(db, 'canadabuys');
    expect(saved).toHaveLength(8);
    expect(db.records.get('award:canadabuys:award-v2:id:CW2449122')).toMatchObject({ kind: 'award', title: expect.any(String), data: {
      importKey: 'canadabuys:award-v2:id:CW2449122', identityStatus: 'source_id', contractStart: '2026-04-17', contractEnd: '2027-06-05',
      contractValue: 446537.12, currency: 'CAD', bcMatch: ['delivery', 'supplier'], collectionRunId: 'run-1', starred: false,
      attachmentLookup: { kind: 'opportunity', field: 'opportunityId', value: 'WS5481757325' },
    } });
    expect(db.records.get('award:bc-bid-1')).toEqual(before);
    const state = db.states.get(CB_KEY);
    expect(state).toMatchObject({ version: 1, sourceId: 'canadabuys', status: 'complete', ownerRunId: 'run-1', leaseUntil: null, error: null,
      units: { '2026-2027': { status: 'complete', offset: 8, total: 8, bcMatch: ['delivery', 'buyer', 'supplier'], sourceRows: { 'award-notices': 8, 'contract-history': 4 },
        files: { 'award-notices': { status: 'read', url: AN_URL, rows: 8, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }, 'contract-history': { status: 'read', url: CH_URL, rows: 4 } } } } });
    // The cursor was committed in the same transaction as the awards.
    expect(recordCommits(db)[0].entries.find((entry: any) => entry.key === CB_KEY).value.units['2026-2027'].offset).toBe(8);
  });

  it('recognises the same files on the next run and rewrites nothing; restart imports them again without changing records', async () => {
    const db = stack();
    await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() });
    const commits = recordCommits(db).length;
    await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-2', { now: clock('2026-11-29T18:00:00.000Z') });
    expect(recordCommits(db)).toHaveLength(commits);
    expect(db.states.get(CB_KEY).units['2026-2027']).toMatchObject({ status: 'complete', unchanged: true, runId: 'run-2' });
    await runAwardCollection(db.host, { sourceId: 'canadabuys', mode: 'restart' }, 'run-3', { now: clock('2026-11-30T18:00:00.000Z') });
    // Restart walks the file again; identical awards are not rewritten (the catalog keeps their revision).
    expect(recordCommits(db)).toHaveLength(commits);
    expect(db.states.get(CB_KEY).units['2026-2027']).toMatchObject({ status: 'complete', unchanged: false, offset: 8 });
  });

  /** The award-notice fixture padded past one response: BC-irrelevant copies of its last row, so the saved awards stay the same. */
  const bigNotices = () => {
    const small = cb('awardNotice-2026-2027.csv').replace(/\r?\n$/, ''), header = small.slice(0, small.indexOf('\n')).replace('\r', '').split(',').map(name => name.replaceAll('"', '').replace('\uFEFF', ''));
    const cells = header.map(name => name === 'referenceNumber-numeroReference' ? 'PAD' : name === 'title-titre-eng' ? `"Écluse, ${'x'.repeat(4000)}"` : '');
    return small + '\n' + Array.from({ length: 5300 }, (_, i) => cells.map(cell => cell === 'PAD' ? `pad-${i}` : cell).join(',')).join('\n') + '\n';
  };

  it('reads a file over the 20 MiB response limit in parts of one version and saves the same awards', async () => {
    const db = stack(), big = bigNotices(), size = Buffer.byteLength(big);
    expect(size).toBeGreaterThan(20 * 1024 * 1024);
    db.files[AN_URL] = big;
    const output = await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() });
    expect(output).toMatchObject({ status: 'complete', sources: [{ outcome: 'complete' }] });
    const ranges = db.requests.filter(request => request.url === AN_URL && request.method === 'GET').map(request => request.headers.range);
    expect(ranges).toEqual(['bytes=0-8388607', 'bytes=8388608-16777215', `bytes=16777216-${size - 1}`]);
    expect(awards(db, 'canadabuys')).toHaveLength(8);
    expect(db.states.get(CB_KEY).units['2026-2027'].files['award-notices']).toMatchObject({ status: 'read', bytes: size, rows: 5308,
      sha256: createHash('sha256').update(big).digest('hex'), lastModified: 'Sat, 28 Nov 2026 15:01:50 GMT' });
  });

  it('retries instead of joining parts of two versions when the file is replaced while it is read', async () => {
    const db = stack(); db.files[AN_URL] = bigNotices();
    const host = async (method: string, input: any) => {
      const response = await db.host(method, input);
      if (method === 'network.fetch' && input.headers?.range?.startsWith('bytes=0-')) db.etag = 'v2';
      return response;
    };
    const envelope: any = await awardsSlice(host, { sourceId: 'canadabuys' }, 'run-1', { step: 1, checkpoint: null, attempt: 0, deadlineAt: new Date(Date.parse(t0) + 600_000).toISOString() }, { now: clock() });
    expect(envelope).toMatchObject({ resumable: 'retry', error: { message: expect.stringContaining('replaced while it was being read') } });
    expect(awards(db, 'canadabuys')).toHaveLength(0);
  });

  it('on a Zoer that cannot read files in parts, says so and still saves the other file', async () => {
    const db = stack(); db.files[AN_URL] = bigNotices(); db.ranges = false;
    const output = await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() });
    expect(output).toMatchObject({ status: 'incomplete', sources: [{ outcome: 'partial' }] });
    expect(db.states.get(CB_KEY).units['2026-2027']).toMatchObject({ status: 'incomplete', files: { 'award-notices': { status: 'too_large', reason: 'host' } },
      error: { code: 'source_too_large', message: expect.stringContaining('update Zoer') } });
    // Contract history alone: its two BC references.
    expect(awards(db, 'canadabuys').map(row => row.data.sourceAwardId).sort()).toEqual(['CW2449122', 'CW2458035']);
  });

  it('does not start on a file far over the limit', async () => {
    const db = stack(); db.lengths[AN_URL] = 107_000_000;
    await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() });
    expect(db.requests.filter(request => request.url === AN_URL).map(request => request.method)).toEqual(['HEAD']);
    expect(db.states.get(CB_KEY).units['2026-2027'].error).toMatchObject({ code: 'source_too_large', message: expect.stringContaining('too large to read (102.0 MiB)') });
  });

  it('downloads each file once per run: a step that runs out of time leaves the year incomplete for the next run', async () => {
    const db = stack(), now = clock();
    const envelope: any = await awardsSlice(db.host, { sourceId: 'canadabuys' }, 'run-1', { step: 1, checkpoint: null, attempt: 0, deadlineAt: new Date(Date.parse(t0) + 20_000).toISOString() }, { now });
    // The run ends instead of going back to the same files in another step.
    expect(envelope).toMatchObject({ resumable: 'done', output: { status: 'incomplete' } });
    expect(db.states.get(CB_KEY).units['2026-2027']).toMatchObject({ status: 'incomplete', offset: 0, total: 8, error: { code: 'time_budget' } });
    expect(db.requests.filter(request => request.method === 'GET')).toHaveLength(2);
    await runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-2', { now: clock('2026-11-29T18:00:00.000Z') });
    expect(db.states.get(CB_KEY).units['2026-2027']).toMatchObject({ status: 'complete', offset: 8 });
    expect(awards(db, 'canadabuys')).toHaveLength(8);
  });

  it('fails the run only when nothing could be read, keeping saved awards', async () => {
    const db = stack();
    db.files[AN_URL] = 404; db.files[CH_URL] = 404;
    await expect(runAwardCollection(db.host, { sourceId: 'canadabuys' }, 'run-1', { now: clock() })).rejects.toThrow(/canadabuys \(source_not_found/);
    expect(db.states.get(CB_KEY)).toMatchObject({ status: 'incomplete', units: { '2026-2027': { status: 'failed', error: { code: 'source_not_found' } } } });
    expect(db.records.has('award:bc-bid-1')).toBe(true);
  });

  it('keeps only the BC matches asked for, and refuses options that do not apply', async () => {
    const db = stack();
    await runAwardCollection(db.host, { sourceId: 'canadabuys', bcMatch: ['buyer'], datasets: ['award-notices'] }, 'run-1', { now: clock() });
    expect(awards(db, 'canadabuys').map(row => row.data.sourceAwardId)).toEqual(['cb-726-60726307']);
    expect(db.requests.every(request => request.url === AN_URL)).toBe(true);
    for (const input of [{ sourceId: 'canadabuys', portals: ['nanaimo'] }, { sourceId: 'bidsandtenders', bcMatch: ['buyer'] }, { sourceId: 'canadabuys', fiscalYears: ['2027-2028'] },
      { sourceId: 'all', portals: ['nanaimo'] }, { sourceId: 'bc-bid' }, { sourceId: 'canadabuys', since: '2026-01-01' }, { sourceId: 'bidsandtenders', portals: ['nowhere'] }]) {
      await expect(runAwardCollection(stack().host, input, 'run-x', { now: clock() })).rejects.toThrow('Invalid award collection request.');
    }
  });
});

describe('awards.collect: bids&tenders', () => {
  it('saves the awarded notices of a portal from their notice pages and records the pass', async () => {
    const db = stack();
    const output = await runAwardCollection(db.host, { sourceId: 'bidsandtenders', portals: ['nanaimo'] }, 'run-1', { now: clock() });
    expect(output).toMatchObject({ status: 'complete', sources: [{ sourceId: 'bidsandtenders', outcome: 'complete', units: { total: 1, complete: 1 } }] });
    const saved = awards(db, 'bidsandtenders');
    expect(saved).toHaveLength(5);
    expect(saved[0].data).toMatchObject({ successfulSupplier: 'Eaves Motor Sales', awardDate: '2026-11-06', durationMonths: 12, contractEndEstimate: '2027-11-06', issuingOrganization: 'City of Nanaimo' });
    expect(JSON.stringify(saved)).not.toContain('example.invalid');
    expect(db.states.get(BT_KEY)).toMatchObject({ status: 'complete', units: { nanaimo: { status: 'complete', cursor: null, listedTotal: 5, noticesListed: 5, detailsRead: 5, awardsSaved: 5, detailsFailed: 0 } } });
    // Homepage, one search page, five notice pages; only GET and form POST, no headers outside Zoer's allowed set.
    expect(db.requests).toHaveLength(7);
    for (const request of db.requests) expect(Object.keys(request.headers).every(name => ['accept', 'content-type'].includes(name))).toBe(true);
  });

  it('reads only notices not saved yet on the next run, and retries pages that failed', async () => {
    const db = stack();
    const failing = db.awarded[2].Id;
    db.detail[failing] = 404;
    const first = await runAwardCollection(db.host, { sourceId: 'bidsandtenders', portals: ['nanaimo'] }, 'run-1', { now: clock() });
    expect(first).toMatchObject({ status: 'incomplete', sources: [{ outcome: 'partial' }] });
    expect(db.states.get(BT_KEY).units.nanaimo).toMatchObject({ status: 'incomplete', detailsFailed: 1, error: { code: 'details_failed' }, warnings: [expect.stringContaining('HTTP 404')] });
    expect(awards(db, 'bidsandtenders')).toHaveLength(4);
    db.requests.length = 0; delete db.detail[failing];
    db.awarded.unshift(...listing(7).slice(5)); // two newer awards appear at the top
    await runAwardCollection(db.host, { sourceId: 'bidsandtenders', portals: ['nanaimo'] }, 'run-2', { now: clock('2026-11-29T18:00:00.000Z') });
    const details = db.requests.filter(request => request.url.includes('/Tender/Detail/')).map(request => request.url.slice(-36));
    expect(details.sort()).toEqual([failing, db.awarded[0].Id, db.awarded[1].Id].sort());
    expect(awards(db, 'bidsandtenders')).toHaveLength(7);
    expect(db.states.get(BT_KEY).units.nanaimo).toMatchObject({ status: 'complete', detailsFailed: 0, error: null });
  });

  it('stops a step at its request share and continues on the same page in the next step without reading a page twice', async () => {
    const db = stack();
    db.awarded = listing(130);
    const input = { sourceId: 'bidsandtenders', portals: ['nanaimo'] };
    let checkpoint: AwardCheckpoint | null = null, steps = 0;
    const now = clock();
    for (;;) {
      const before = db.requests.length;
      const envelope: any = await awardsSlice(db.host, input, 'run-1', { step: ++steps, checkpoint, attempt: 0, deadlineAt: new Date(Date.parse(now()) + 600_000).toISOString() }, { now });
      expect(db.requests.length - before).toBeLessThanOrEqual(STEP_REQUESTS);
      if (envelope.resumable === 'done') { expect(envelope.output).toMatchObject({ status: 'complete' }); break; }
      expect(envelope.resumable).toBe('continue');
      checkpoint = envelope.checkpoint;
      expect(db.states.get(BT_KEY).units.nanaimo.status).toBe('running');
      expect(steps).toBeLessThan(10);
    }
    // 130 notice pages at most 60 requests a step (homepage and search page included): three steps or more.
    expect(steps).toBeGreaterThanOrEqual(3);
    const details = db.requests.filter(request => request.url.includes('/Tender/Detail/')).map(request => request.url);
    expect(new Set(details).size).toBe(130);
    expect(details).toHaveLength(130);
    expect(awards(db, 'bidsandtenders')).toHaveLength(130);
    expect(db.states.get(BT_KEY).units.nanaimo).toMatchObject({ status: 'complete', noticesListed: 130, detailsRead: 130, awardsSaved: 130 });
  });

  it('asks Zoer to retry later when a portal is busy, keeping what it saved', async () => {
    const db = stack();
    db.detail[db.awarded[3].Id] = 503;
    const envelope: any = await awardsSlice(db.host, { sourceId: 'bidsandtenders', portals: ['nanaimo'] }, 'run-1', { step: 1, checkpoint: null, attempt: 0, deadlineAt: '2026-11-28T18:30:00.000Z' }, { now: clock() });
    expect(envelope).toMatchObject({ resumable: 'retry', error: { code: 'source_http_error' } });
    expect(awards(db, 'bidsandtenders')).toHaveLength(3);
    expect(db.states.get(BT_KEY).units.nanaimo).toMatchObject({ status: 'running', cursor: { start: 0, skip: db.awarded.slice(0, 3).map((row: any) => row.Id) } });
  });

  it('skips notices that closed before `since`', async () => {
    const db = stack();
    await runAwardCollection(db.host, { sourceId: 'bidsandtenders', portals: ['nanaimo'], since: '2026-11-01' }, 'run-1', { now: clock() });
    // Every fixture notice closed on Oct 21, 2026: nothing is read beyond the listing.
    expect(db.requests.filter(request => request.url.includes('/Tender/Detail/'))).toHaveLength(0);
    expect(db.states.get(BT_KEY).units.nanaimo.status).toBe('complete');
  });
});

describe('awards.collect manifest', () => {
  const action = (manifest as any).integration.actions.find((item: any) => item.id === 'awards.collect');
  it('is a schedulable, resumable local_write action within the request budget', () => {
    expect(action).toMatchObject({ effect: 'local_write', approval: 'when_configured', requiredCapabilities: ['artifact-store', 'network-egress'],
      networkSession: { cookies: 'run', formPost: true }, resumable: { lock: { input: 'sourceId', group: 'awards' }, cleanup: true } });
    expect(action.approval).not.toBe('always');
    expect(action.resourceLimits.maxNetworkRequests).toBeGreaterThanOrEqual(STEP_REQUESTS);
    expect(action.resourceLimits.maxNetworkResponseBytes).toBe(20 * 1024 * 1024);
    expect(action.inputSchema.properties.sourceId.enum).toEqual(['all', 'canadabuys', 'bidsandtenders', 'municipal-sites']);
    expect(action.inputSchema.properties.portals.maxItems).toBe(BIDSANDTENDERS_PORTALS.length);
    expect(action).not.toHaveProperty('outputSchema.properties.failed');
  });
  it('reads only allowlisted hosts: CanadaBuys, the bids&tenders portals and the award-publishing local government sites', () => {
    const allowlist: string[] = (manifest as any).integration.networkAllowlist;
    // 0.47.0 added www.rdck.ca, www.rdbn.bc.ca and www.tnrd.ca (54 → 57 of 64).
    expect(allowlist).toHaveLength(57);
    for (const host of ['canadabuys.canada.ca', ...BIDSANDTENDERS_PORTALS.map(portal => portal.host), ...AWARD_SITE_PORTALS.map(portal => portal.host)]) expect(allowlist).toContain(host);
    expect((manifest as any).version).toMatch(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  });
  it('gives awards.collect the same 64 MiB output budget as the other collectors', () => {
    // Saved records stream over the worker's stdout; one CanadaBuys fiscal year exceeded 4 MiB on live (0.47.0).
    const action = (manifest as any).integration.actions.find((entry: any) => entry.id === 'awards.collect');
    expect(action.resourceLimits.maxOutputBytes).toBe(67108864);
  });
  it('accepts contract start and end on imported awards', () => {
    const fields = (manifest as any).integration.actions.find((item: any) => item.id === 'awards.import').inputSchema.properties.records.items.properties;
    expect(fields.contractStart).toEqual({ type: ['string', 'null'], maxLength: 40 });
    expect(fields.contractEnd).toEqual({ type: ['string', 'null'], maxLength: 40 });
  });
});
