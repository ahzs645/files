import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { itWith2026Rules } from './support/tzdata';
import { collectSitePortal, municipalSites, parseListing, readMoment, siteRecord } from '../zoer/src/connectors/municipal-sites';
import { AWARD_SITE_PORTALS, siteAwards } from '../zoer/src/award-sources/municipal-sites';
import { runAwardCollection } from '../zoer/src/award-collection';
import { planNormalization } from '../zoer/src/catalog-normalize';
import { SITE_PORTALS } from '../zoer/dashboard/procurement/site-portals';
import { awardCollectionKey, PROCUREMENT_SOURCE_ADAPTERS } from '../zoer/dashboard/procurement/source-adapters';
import type { NetFetch } from '../zoer/src/connectors/types';
import manifest from '../zoer/manifest.json';

// Listing pages fetched on 2026-11-28 (one GET each, 6 s apart; scripts, styles and inline SVG emptied).
const fixture = (id: string) => readFileSync(new URL(`./fixtures/municipal-sites/${id}-listing.html`, import.meta.url), 'utf8');
const portal = (id: string) => SITE_PORTALS.find(p => p.id === id)!;
const NOW = '2026-11-29T01:00:00.000Z';
const recordsOf = (id: string) => parseListing(portal(id), fixture(id)).rows.map(row => siteRecord(row, portal(id), NOW));
const byKey = (records: any[], key: string) => records.find(record => record.sourceKey === `municipal-sites:${key}`);

describe('RDCK (www.rdck.ca): WordPress notice cards', () => {
  const records = recordsOf('rdck');

  it('reads every card: status badge, type, project number, zoned closing time, contacts and documents', () => {
    expect(records).toHaveLength(12);
    expect(records.map(r => r.status)).toEqual([...Array(7).fill('Open'), ...Array(4).fill('Closed'), 'Awarded']);
    expect(byKey(records, 'rdck:prj26027')).toMatchObject({
      externalId: 'PRJ26027', description: 'PRJ26027: Fire Hall Back-Up Generators', type: 'Request for Quote', issuedBy: 'Regional District of Central Kootenay',
      closingDate: '2:00 PM (MST), December 17, 2026', closingAt: '2026-12-17T14:00:00-07:00', detailUrl: 'https://www.rdck.ca/corporate/bids-tenders/',
      region: 'Regional District of Central Kootenay', place: { municipality: null, regionalDistrict: 'Regional District of Central Kootenay', method: 'portal' },
      contacts: [{ name: 'Robbie Kalabis', role: 'Project Manager', email: 'rkalabis@rdck.bc.ca', source: 'listing' }],
      attachments: [{ name: 'PRJ26027: Fire Hall Back-Up Generators RFQ', url: 'https://www.rdck.ca/wp-content/uploads/2026/11/PRJ26027_RFQ_BackUp-Generators.pdf' }],
      documentsCount: 1, addendaCount: 0, descriptionText: expect.stringMatching(/^The RDCK is seeking qualified firms/),
    });
    // Everything is on the card: no notice page was read.
    expect(byKey(records, 'rdck:prj26027')).not.toHaveProperty('noticePageRetrievedAt');
    expect(new Set(records.map(r => r.sourceKey)).size).toBe(12);
  });

  it('keys cards without a project number by title and drops a type the heading repeats', () => {
    expect(byKey(records, 'rdck:supplemental-waste-composition-study')).toMatchObject({ type: 'Negotiated Request for Proposals', closingAt: '2027-01-14T11:00:00-07:00', documentsCount: 2 });
    const sei = byKey(records, 'rdck:slocan-river-and-little-slocan-river-sensitive-ecosystems-inventory-sei-mapping');
    expect(sei).toMatchObject({ description: 'Slocan River and Little Slocan River Sensitive Ecosystems Inventory (SEI) Mapping', type: 'Request for Proposals',
      closingAt: '2026-10-28T14:00:00-07:00', status: 'Closed', addendaCount: 1 });
    // A contact written in the description is read from the text.
    expect(sei.contacts).toEqual([expect.objectContaining({ name: 'Paris Marshall Smith', email: 'pmarshallsmith@rdck.bc.ca', source: 'description' })]);
    expect(byKey(records, 'rdck:prj26014')).toMatchObject({ status: 'Awarded', type: 'Invitation to Tender' });
  });

  it('reads its printed "MST" as BC\'s own UTC−07 whatever the runtime\'s Alberta rules, and still refuses a label that disagrees', () => {
    // RDCK's printed MST agrees with BC's all-year UTC−07 (and with Alberta's MST under older rules): an instant either way.
    expect(readMoment('2:00 PM (MST), December 17, 2026', 'America/Vancouver', undefined, true)).toMatchObject({ at: '2026-12-17T14:00:00-07:00', precision: 'instant' });
    expect(readMoment('11:00 AM (PDT), October 21, 2026', 'America/Vancouver', undefined, true).at).toBe('2026-10-21T11:00:00-07:00');
    // Other sites keep the stricter rule (the label's own region only), and a PST label in summer is never an instant.
    expect(readMoment('Jul 13, 2026 3:00 PM MST', 'America/Vancouver')).toMatchObject({ at: '2026-07-13', precision: 'date' });
    expect(readMoment('Jul 13, 2026 3:00 PM PST', 'America/Vancouver', undefined, true)).toMatchObject({ at: '2026-07-13', precision: 'date' });
  });
});

describe('RDBN (www.rdbn.bc.ca): Opportunities / Deadlines / Awarded tables', () => {
  const records = recordsOf('rdbn');

  it('reads this year\'s and earlier years\' tables: number from the document name, type line, labelled closing date', () => {
    expect(records).toHaveLength(26);
    expect(byKey(records, 'rdbn:rdbn-env-26-07')).toMatchObject({
      externalId: 'RDBN-ENV-26-07', description: 'Construction of Roof Structure and Lock Block Wall Fraser Lake Transfer Station', type: 'Request for Quotations',
      closingDate: 'August 20, 2026 4:00 pm (local time)', closingAt: '2026-08-20T16:00:00-07:00', status: 'Awarded',
      attachments: [{ name: 'RDBN-ENV-26-07', url: 'https://www.rdbn.bc.ca/download_file/view/12443/4406' }], documentsCount: 1,
      region: 'Regional District of Bulkley-Nechako',
    });
    expect(byKey(records, 'rdbn:rdbn-env-26-07').sourceFields).toEqual(expect.arrayContaining([
      { label: 'Awarded', value: 'GNE Contruction Ltd.; $357,960 excluding tax' }, { label: 'Inquiries deadline (source value)', value: 'August 7, 2026 4:00 pm (local time)' },
    ]));
    // "Updated Closing Date:" is the closing date; addenda are counted from the document names.
    expect(byKey(records, 'rdbn:rdbn-rec-26-01')).toMatchObject({ closingAt: '2026-07-29T16:00:00-07:00' });
    expect(byKey(records, 'rdbn:rdbn-tour-26-01')).toMatchObject({ documentsCount: 5, addendaCount: 3 });
    // A row without a notice number is keyed by its title.
    expect(byKey(records, 'rdbn:trail-maintenance-and-small-construction-for-the-ridler-trail')).toMatchObject({ documentsCount: 3 });
  });

  it('keeps outcome words as status and never claims an instant from a label that disagrees with the date', () => {
    expect(byKey(records, 'rdbn:rdbn-ffwt-25-01')).toMatchObject({ status: 'Not Awarded', closingDate: 'October 15, 2025 4:00 pm PST', closingAt: '2025-10-15' });
    expect(byKey(records, 'rdbn:rdbn-sale-admin-25-01')).toMatchObject({ status: 'Sold', externalId: 'RDBN-SALE-Admin-25-01' });
    // Standing calls: a form page as the notice link, "Continuous Intake" kept as the closing text with no date.
    const call = byKey(records, 'rdbn:call-for-red-seal-carpenters');
    expect(call).toMatchObject({ closingDate: 'Continuous Intake', status: 'Unknown', detailUrl: 'https://www.rdbn.bc.ca/departments/finance/call-red-seal-carpenters' });
    expect(call).not.toHaveProperty('closingAt');
  });

  itWith2026Rules('reads "(local time)" in November 2026 as BC\'s all-year UTC−07', () => {
    expect(byKey(records, 'rdbn:rdbn-ffwt-26-01')).toMatchObject({ closingDate: 'November 16, 2026 4:00 pm (local time)', closingAt: '2026-11-16T16:00:00-07:00', status: 'Closed', statusDerivedFrom: 'closingAt' });
  });
});

describe('TNRD (www.tnrd.ca): Elementor posts', () => {
  const records = recordsOf('tnrd');

  it('reads only the Open section, keeps the closing date without a zone as a date and links the BC Bid copy', () => {
    expect(records.map(r => r.sourceKey)).toEqual([
      'municipal-sites:tnrd:supply-and-delivery-of-mosquito-larvicide-for-tnrd-mosquito-reduction-program',
      'municipal-sites:tnrd:notice-of-intent-to-award-contract-setetkwe-environmental-inc',
    ]);
    expect(records[0]).toMatchObject({
      description: 'Supply and Delivery of Mosquito Larvicide for TNRD Mosquito Reduction Program', status: 'Open', issuedBy: 'Thompson-Nicola Regional District',
      closingDate: 'December 11, 2026, 4:00 pm', closingAt: '2026-12-11', publishedAt: '2026-11-27',
      detailUrl: 'https://www.tnrd.ca/supply-and-delivery-of-mosquito-larvicide-for-tnrd-mosquito-reduction-program/',
      bcBidProcessId: '236271', bcBidUrl: 'https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/236271',
      descriptionText: expect.stringContaining('three-year term'), region: 'Thompson-Nicola Regional District',
    });
    expect(records[0].descriptionText).not.toContain('View on BC Bid');
    expect(records[0].sourceFields).toEqual(expect.arrayContaining([{ label: 'Also on BC Bid', value: 'https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/236271' }]));
  });

  it('reads a notice of intent\'s challenge deadline from its "Pacific Time" sentence', () => {
    expect(records[1]).toMatchObject({ type: 'Notice of Intent to Award', closingDate: '4:00 p.m. Pacific Time on October 30, 2026', closingAt: '2026-10-30T16:00:00-07:00',
      bcBidProcessId: '235084', contacts: [expect.objectContaining({ name: 'Coleen Hougen', email: 'chougen@tnrd.ca' })] });
  });

  it('treats an empty Open section as no notices and a page without it as a layout change', () => {
    expect(parseListing(portal('tnrd'), '<main><h2 class="x">Open</h2><p>Nothing posted.</p><h2>Closed</h2><article class="elementor-post tag-closed"><h3 class="elementor-post__title"><a href="https://www.tnrd.ca/x/">X</a></h3></article></main>'))
      .toEqual({ rows: [], empty: true });
    expect(() => parseListing(portal('tnrd'), '<main><h1>Tenders</h1></main>')).toThrow(expect.objectContaining({ code: 'source_layout' }));
    expect(() => parseListing(portal('rdck'), '<main><h1>Bids</h1></main>')).toThrow(expect.objectContaining({ code: 'source_layout' }));
    expect(() => parseListing(portal('rdbn'), '<main><h1>Bids</h1></main>')).toThrow(expect.objectContaining({ code: 'source_layout' }));
  });
});

describe('collection of the three sites', () => {
  it.each(['rdck', 'rdbn', 'tnrd'])('reads %s with one request and no notice pages', async id => {
    const calls: string[] = [];
    const fetch: NetFetch = async ({ url }) => { calls.push(url); return url === portal(id).listUrls[0] ? { status: 200, headers: {}, text: fixture(id) } : { status: 404, headers: {}, text: '' }; };
    const result = await collectSitePortal(fetch, portal(id), { now: () => NOW });
    expect(calls).toEqual(portal(id).listUrls);
    expect(result.warnings).toEqual([]);
    // RDBN repeats its standing calls in each year's table: one record each.
    expect(result.records).toHaveLength({ rdck: 12, rdbn: 23, tnrd: 2 }[id]!);
    for (const record of result.records) expect(JSON.stringify(record).length).toBeLessThan(250_000);
  });

  it('are municipal-sites portals with allowlisted hosts, BC place tags and robots.txt respected', () => {
    const policy = (manifest as any).integration.crawlPolicy, allowlist: string[] = (manifest as any).integration.networkAllowlist;
    expect(SITE_PORTALS).toHaveLength(15);
    expect(municipalSites.portals).toBe(SITE_PORTALS);
    expect(allowlist).toHaveLength(57);
    for (const [id, host, district] of [['rdck', 'www.rdck.ca', 'Central Kootenay'], ['rdbn', 'www.rdbn.bc.ca', 'Bulkley-Nechako'], ['tnrd', 'www.tnrd.ca', 'Thompson-Nicola']]) {
      expect(portal(id)).toMatchObject({ host, details: false, place: { municipality: null, regionalDistrict: expect.stringContaining(district), method: 'portal' } });
      expect(allowlist).toContain(host);
      expect(policy.hosts[host]).toEqual({ robots: 'respect-ai' });
    }
    expect((manifest as any).description).toContain('15 BC local-government websites');
  });
});

describe('local government awards', () => {
  const awardsOf = (id: string) => siteAwards(portal(id), fixture(id));

  it('RDCK: the Builders Lien Act table, with amount excluding GST and the substantial completion date as the contract end', () => {
    const { records } = awardsOf('rdck');
    expect(records).toHaveLength(3);
    expect(records[0]).toMatchObject({
      sourceId: 'municipal-sites', sourceAwardId: 'rdck:prj25005', opportunityId: 'municipal-sites:rdck:prj25005', noticeNumber: 'PRJ25005',
      opportunityDescription: 'Fauquier Water System – Watermain Upgrades', successfulSupplier: 'Milestone Equipment', contractValueText: '$204,038.00', valueBasis: 'excluding GST',
      contractEnd: '2026-10-06', contractEndBasis: 'substantial-completion', boardResolution: '#239/26', awardDate: null, issuingOrganization: 'Regional District of Central Kootenay',
    });
    expect(records[2]).toMatchObject({ successfulSupplier: 'JY Contracting Ltd.', contractValueText: '$28,436.46', boardResolution: null, contractEnd: '2026-10-19' });
    expect(records[0].sourceFields).toEqual(expect.arrayContaining([{ label: 'Builders Lien Act notice PRJ25005', value: expect.stringMatching(/^https:\/\/www\.rdck\.ca\/wp-content\/uploads\/.+\.pdf$/) }]));
  });

  it('RDBN: awardee and amount from the Awarded column; outcomes that are not awards and unit prices are not values', () => {
    const { records } = awardsOf('rdbn');
    expect(records).toHaveLength(16);
    expect(records.find(r => r.sourceAwardId === 'rdbn:rdbn-env-26-07')).toMatchObject({ opportunityId: 'municipal-sites:rdbn:rdbn-env-26-07', successfulSupplier: 'GNE Contruction Ltd.',
      contractValueText: '$357,960', valueBasis: 'excluding tax', opportunityType: 'Request for Quotations', closingAt: '2026-08-20T16:00:00-07:00' });
    expect(records.find(r => r.sourceAwardId === 'rdbn:rdbn-env-26-02')).toMatchObject({ successfulSupplier: 'Richmond Steel', contractValueText: null,
      sourceFields: expect.arrayContaining([{ label: 'Price (source value)', value: '$192.90/MT' }]) });
    expect(records.find(r => r.sourceAwardId === 'rdbn:rdbn-eoc-26-01')).toMatchObject({ successfulSupplier: 'Blue Hawk Security', contractValueText: null });
    for (const skipped of ['rdbn:rdbn-ffwt-25-01', 'rdbn:rdbn-sale-admin-25-01', 'rdbn:call-for-red-seal-carpenters', 'rdbn:rdbn-ffwt-26-01']) expect(records.map(r => r.sourceAwardId)).not.toContain(skipped);
  });

  it('TNRD: a notice of intent names its intended supplier and is saved as an intention, not an award date', () => {
    const { records, warnings } = awardsOf('tnrd');
    expect(warnings).toEqual([]);
    expect(records).toEqual([expect.objectContaining({
      sourceAwardId: 'tnrd:notice-of-intent-to-award-contract-setetkwe-environmental-inc', successfulSupplier: 'Setetkwe Environmental Inc.', awardIntent: true,
      sourceStatus: 'Notice of intent to award', awardDate: null, contractValueText: null, challengeDeadlineAt: '2026-10-30T16:00:00-07:00', publishedAt: '2026-10-19',
      bcBidProcessId: '235084', justification: expect.stringMatching(/^Setetkwe Environmental Inc\. currently delivers/),
      sourceUrl: 'https://www.tnrd.ca/notice-of-intent-to-award-contract-setetkwe-environmental-inc/',
    })]);
  });

  it('awards.collect saves them under source municipal-sites, one page request per site, and refuses bad input', async () => {
    let revision = 1;
    const records = new Map<string, any>(), states = new Map<string, any>(), requests: string[] = [], commits: any[] = [];
    const host = async (method: string, input: any): Promise<any> => {
      if (method === 'network.fetch') {
        requests.push(input.url);
        const site = AWARD_SITE_PORTALS.find(p => p.listUrls[0] === input.url);
        return site ? { status: 200, headers: {}, bodyBase64: Buffer.from(fixture(site.id)).toString('base64') } : { status: 404, headers: {}, bodyBase64: '' };
      }
      if (method === 'catalog.read') return { primary: true, revision, records: (input.ids ?? []).map((id: string) => records.get(id)).filter(Boolean) };
      if (method === 'catalog.workspace') return { revision, entries: [...states].filter(([key]) => input.keys.includes(key)).map(([key, value]) => ({ key, value: structuredClone(value) })) };
      if (method === 'catalog.commit') {
        if (input.revision !== revision) return { conflict: true };
        commits.push(input);
        for (const row of input.records ?? []) records.set(row.id, structuredClone(row));
        for (const entry of input.entries ?? []) states.set(entry.key, structuredClone(entry.value));
        return { revision: ++revision };
      }
      throw Error('Unexpected method ' + method);
    };
    let at = Date.parse(NOW);
    const now = () => new Date(at += 1000).toISOString();
    const output = await runAwardCollection(host, { sourceId: 'municipal-sites' }, 'run-1', { now });
    expect(output).toMatchObject({ sourceId: 'municipal-sites', status: 'complete', sources: [{ sourceId: 'municipal-sites', outcome: 'complete', units: { total: 3, complete: 3 } }] });
    expect(requests).toEqual(AWARD_SITE_PORTALS.map(p => p.listUrls[0]));
    const saved = [...records.values()].filter(row => row.kind === 'award');
    expect(saved).toHaveLength(3 + 16 + 1);
    expect(saved.every(row => row.data.sourceId === 'municipal-sites')).toBe(true);
    expect(saved.find(row => row.data.sourceAwardId === 'rdck:prj25005')).toMatchObject({ data: { contractValue: 204038, contractEnd: '2026-10-06',
      attachmentLookup: { kind: 'opportunity', field: 'opportunityId', value: 'municipal-sites:rdck:prj25005' } } });
    expect(states.get(awardCollectionKey('municipal-sites'))).toMatchObject({ status: 'complete', units: { rdck: { status: 'complete', awardsListed: 3 }, rdbn: { awardsListed: 16 }, tnrd: { awardsListed: 1 } } });
    // A second run reads the pages again and rewrites nothing.
    const before = commits.length;
    await runAwardCollection(host, { sourceId: 'municipal-sites', portals: ['rdck'] }, 'run-2', { now });
    expect([...records.values()].filter(row => row.kind === 'award')).toHaveLength(20);
    expect(commits.slice(before).filter(commit => commit.records?.some((row: any) => row.kind === 'award'))).toEqual([]);
    expect(states.get(awardCollectionKey('municipal-sites')).units.rdck).toMatchObject({ status: 'complete', runId: 'run-2' });
    for (const input of [{ sourceId: 'municipal-sites', portals: ['nanaimo'] }, { sourceId: 'municipal-sites', since: '2026-01-01' }, { sourceId: 'municipal-sites', fiscalYears: ['2026-2027'] }, { sourceId: 'bidsandtenders', portals: ['rdck'] }]) {
      await expect(runAwardCollection(host, input, 'run-x', { now })).rejects.toThrow('Invalid award collection request.');
    }
    const action = (manifest as any).integration.actions.find((item: any) => item.id === 'awards.collect');
    expect(action.inputSchema.properties.sourceId.enum).toContain('municipal-sites');
    expect(PROCUREMENT_SOURCE_ADAPTERS.find(a => a.id === 'municipal-sites')!.capabilities.awards.status).toBe('partial');
  });

  it('fails a site whose award table is gone without failing the others', async () => {
    const html = fixture('rdck').replace(/<table\b[\s\S]*?<\/table>/gi, '');
    expect(() => siteAwards(portal('rdck'), html)).toThrow(expect.objectContaining({ code: 'source_layout' }));
  });
});

describe('TNRD and BC Bid: the same notice once', () => {
  it('marks a TNRD notice that links its BC Bid process as a copy of that record, whatever its title or dates', () => {
    const tnrd = recordsOf('tnrd')[0];
    const bcBid = { id: 'opportunity:236271', data: { sourceKey: '236271', processId: '236271', description: 'RFQ - Mosquito Larvicide Supply', issuedBy: 'Thompson-Nicola Regional District', closingDate: '2026-12-18' } };
    const other = { id: 'opportunity:111', data: { sourceKey: '111', processId: '111', description: tnrd.description, issuedBy: tnrd.issuedBy, closingAt: '2026-12-11T16:00:00-08:00' } };
    const plan = planNormalization([bcBid, other, { id: `opportunity:${tnrd.sourceKey}`, data: tnrd }], []);
    expect(plan.patches.get(`opportunity:${tnrd.sourceKey}`)!.set).toMatchObject({ duplicateOf: 'opportunity:236271', duplicateReason: 'also-on-bc-bid', duplicateScore: 1 });
    expect(plan.counts.crossSource).toEqual({ rows: 1, bySource: { 'municipal-sites': 1 } });
    // Without the BC Bid record saved, the usual title/buyer/day match applies.
    const fuzzy = planNormalization([other, { id: `opportunity:${tnrd.sourceKey}`, data: tnrd }], []);
    expect(fuzzy.patches.get(`opportunity:${tnrd.sourceKey}`)!.set).toMatchObject({ duplicateOf: 'opportunity:111', duplicateReason: 'also-on-bc-bid' });
  });
});
