import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as canadaBuys from '../zoer/src/award-sources/canadabuys';
import * as bidsAwards from '../zoer/src/award-sources/bidsandtenders';
import { parseListingPage } from '../zoer/src/connectors/bidsandtenders';
import { BIDSANDTENDERS_PORTALS } from '../zoer/dashboard/procurement/portals';
import { addMonths, contractTerm } from '../packages/shared/src/contractAwardTerm';
import { buildContractAwardImportKey, normalizeContractAwardImportRecord } from '../packages/shared/src/contractAwards';

// Fixtures: real rows of the 2026-2027 CanadaBuys files and real bids&tenders pages (2026-11-28), with every contact
// name, email and phone replaced (see tests/fixtures/canadabuys-awards and the *-awarded-* bids&tenders fixtures).
const cbFixture = (name: string) => readFileSync(new URL(`./fixtures/canadabuys-awards/${name}`, import.meta.url), 'utf8');
const btFixture = (name: string) => readFileSync(new URL(`./fixtures/bidsandtenders/${name}`, import.meta.url), 'utf8');
const notices = canadaBuys.parseAwardCsv(cbFixture('awardNotice-2026-2027.csv'), 'award-notices').rows;
const history = canadaBuys.parseAwardCsv(cbFixture('contractHistory-2026-2027.csv'), 'contract-history').rows;
const portal = (id: string) => BIDSANDTENDERS_PORTALS.find(item => item.id === id)!;

describe('CanadaBuys award files', () => {
  it('names the official fiscal-year files and the federal fiscal year', () => {
    expect(canadaBuys.fileUrl('award-notices', '2026-2027')).toBe('https://canadabuys.canada.ca/opendata/pub/2026-2027-awardNotice-avisAttribution.csv');
    expect(canadaBuys.fileUrl('contract-history', '2025-2026')).toBe('https://canadabuys.canada.ca/opendata/pub/2025-2026-contractHistory-contratsOctroyes.csv');
    expect(canadaBuys.fiscalYearOf('2026-03-31')).toBe('2025-2026');
    expect(canadaBuys.fiscalYearOf('2026-04-01')).toBe('2026-2027');
    expect(canadaBuys.validFiscalYear('2026-2027', '2026-11-28')).toBe(true);
    expect(['2027-2028', '2026-2028', '2008-2009', '2026', 2026].map(value => canadaBuys.validFiscalYear(value, '2026-11-28'))).toEqual([false, false, false, false, false]);
    // Award notices have fiscal-year files from 2022-2023 only.
    expect(canadaBuys.publishedFor('award-notices', '2021-2022')).toBe(false);
    expect(canadaBuys.publishedFor('contract-history', '2021-2022')).toBe(true);
  });

  it('reads both files by header and refuses a changed layout instead of reading it as no awards', () => {
    expect(notices).toHaveLength(8);
    expect(history).toHaveLength(4);
    expect(() => canadaBuys.parseAwardCsv(cbFixture('awardNotice-2026-2027.csv').replace('"supplierLegalName-nomLegalFournisseur-eng"', '"supplier"'), 'award-notices'))
      .toThrow(expect.objectContaining({ code: 'source_schema' }));
    expect(() => canadaBuys.parseAwardCsv('', 'contract-history')).toThrow(expect.objectContaining({ code: 'source_schema' }));
    expect(() => canadaBuys.parseAwardCsv('"title-titre-eng"\n"unterminated', 'award-notices')).toThrow(expect.objectContaining({ code: 'source_schema' }));
  });

  it('keeps rows delivered in BC, bought by a BC buyer or won by a BC supplier, and says why', () => {
    const records = canadaBuys.awardRecords({ notices, history });
    expect(records.map(record => [record.sourceAwardId, record.bcMatch])).toEqual([
      ['CW2416941', ['delivery']],
      ['CW2449122', ['delivery', 'supplier']],
      ['CW2458035', ['delivery']],
      ['cb-37-3690314', ['delivery']],
      ['cb-439-13614396', ['delivery']],
      ['cb-539-36975728', ['supplier']],
      ['cb-726-60726307', ['buyer']],
      ['cb-953-6090035', ['delivery']],
    ]);
    // Not BC: an Ontario award notice (MX-444148990616) and a Quebec contract (CW2450657).
    expect(records.some(record => ['MX-444148990616', 'CW2450657'].includes(record.sourceAwardId))).toBe(false);
    // `*Victoria` alone (no `*British Columbia`) counts as delivery in BC.
    expect(records.find(record => record.sourceAwardId === 'cb-439-13614396')!.regionsOfDelivery).toContain('Victoria');
    expect(canadaBuys.awardRecords({ notices, history }, ['delivery']).map(record => record.sourceAwardId)).not.toContain('cb-539-36975728');
    expect(canadaBuys.awardRecords({ notices, history }, ['supplier']).map(record => record.sourceAwardId)).toEqual(['CW2449122', 'cb-539-36975728']);
  });

  it('combines an award notice and its contract-history amendments into one award with its term', () => {
    const record = canadaBuys.awardRecords({ notices, history }).find(item => item.sourceAwardId === 'CW2449122')!;
    expect(record).toMatchObject({
      sourceId: 'canadabuys', opportunityId: 'WS5481757325', contractNumber: 'CW2449122', contactEmail: null,
      contractValueText: '446537.12', currency: 'CAD', awardDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      contractStart: '2026-04-17', contractEnd: '2027-06-05', sourceDatasets: ['award-notices', 'contract-history'], amendmentNumber: '002',
      sourceUrl: 'https://canadabuys.canada.ca/en/tender-opportunities/award-notice/cw2449122', sourceStatus: 'Active',
    });
    expect(record.successfulSupplier).toBeTruthy();
    expect(record.supplierAddress).toContain('British Columbia');
    expect(Object.keys(record.rawSourceData)).toEqual(['awardNotice', 'contractHistory']);
    // A contract only in contract history still becomes an award, from its latest amendment.
    expect(canadaBuys.awardRecords({ history }).find(item => item.sourceAwardId === 'CW2458035')).toMatchObject({ sourceDatasets: ['contract-history'], contractNumber: 'CW2458035' });
  });

  it('keeps contacts out, marks placeholder end dates, cancellations and missing values honestly', () => {
    const records = canadaBuys.awardRecords({ notices, history });
    const text = JSON.stringify(records);
    expect(text).not.toContain('example.invalid');
    expect(text).not.toContain('Contact withheld');
    expect(text).not.toContain('contactInfo');
    expect(text).not.toMatch(/-fra"/);
    const placeholder = records.find(item => item.sourceAwardId === 'cb-37-3690314')!;
    expect(placeholder).toMatchObject({ contractEnd: null, contractEndPlaceholder: true, contractEndRaw: '2100-12-31' });
    expect(records.find(item => item.sourceAwardId === 'cb-953-6090035')).toMatchObject({ contractCancelled: true, sourceStatus: 'Cancelled' });
    // 0.00 amount and 0.00 total: no value published, never "$0".
    expect(records.find(item => item.sourceAwardId === 'cb-539-36975728')).toMatchObject({ contractValueText: null, currency: null });
    // An empty amount with a total: the total.
    expect(records.find(item => item.sourceAwardId === 'CW2416941')).toMatchObject({ contractValueText: '458778.93' });
  });

  it('links award-notice pages only for reference shapes CanadaBuys serves', () => {
    expect(canadaBuys.noticeUrl('cb-121-94123499')).toBe('https://canadabuys.canada.ca/en/tender-opportunities/award-notice/cb-121-94123499');
    expect(canadaBuys.noticeUrl('EN578-172161/001/XN/TA')).toBeNull();
    expect(canadaBuys.awardRecords({ notices, history }).every(record => record.sourceUrl.startsWith('https://'))).toBe(true);
  });

  it('gives each reference a stable source-qualified identity', () => {
    const record = canadaBuys.awardRecords({ notices, history })[0];
    expect(buildContractAwardImportKey(record)).toBe('canadabuys:award-v2:id:CW2416941');
    expect(canadaBuys.awardRecords({ notices, history })).toEqual(canadaBuys.awardRecords({ notices: [...notices].reverse(), history: [...history].reverse() }));
  });
});

describe('bids&tenders awarded notices', () => {
  it('lists awarded notices with the open-notice search shape', () => {
    const listing = parseListingPage(btFixture('nanaimo-Awarded.json'));
    expect(listing.total).toBe(439);
    expect(listing.data.every(row => row.Status === 'Awarded')).toBe(true);
    expect(bidsAwards.awardedSearchUrl(portal('nanaimo'), 'd386603f-57e7-4f6d-9695-8aa1ccc3a07d', 100))
      .toBe('https://nanaimo.bidsandtenders.ca/Module/Tenders/en/Tender/Search/d386603f-57e7-4f6d-9695-8aa1ccc3a07d?status=Awarded&limit=100&start=100&dir=DESC&from=&to=&sort=DateClosing%20DESC,Id');
  });

  it('reads the award date, duration and awarded vendor from a notice page, without the vendor contact', () => {
    const notice = bidsAwards.parseAwardedNotice(btFixture('nanaimo-awarded-detail.html'))!;
    expect(notice).toMatchObject({ awardedOn: '2026-11-06', awardedText: 'Fri Nov 6, 2026 (YST)', durationMonths: 12, awardedStore: true });
    expect(notice.awardees).toEqual([{ company: 'Eaves Motor Sales', address: '2555 Bowen Road, Nanaimo, British Columbia, V9T 3L2, Canada', value: null,
      raw: { CompanyName: 'Eaves Motor Sales', Country: 'Canada', ProvinceState: 'British Columbia', Address1: '2555 Bowen Road', City: 'Nanaimo', PostalCode: 'V9T 3L2', SubmissionName: 'Submission 1', AwardedSort: 0 } }]);
    expect(bidsAwards.parseAwardedNotice(btFixture('metrovancouver-awarded-detail.html'))).toMatchObject({ awardedOn: '2026-11-10', durationMonths: 3, awardees: [{ company: 'Blackwell Consulting Ltd.' }] });
    expect(bidsAwards.parseAwardedNotice('<html><body>Sign in</body></html>')).toBeUndefined();
  });

  it('builds one award per awardee keyed by portal, notice and position, linked to the saved notice', () => {
    const row = JSON.parse(btFixture('nanaimo-Awarded.json')).data[0];
    const records = bidsAwards.awardRecords(row, portal('nanaimo'), bidsAwards.parseAwardedNotice(btFixture('nanaimo-awarded-detail.html'))!);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      sourceId: 'bidsandtenders', sourceAwardId: 'nanaimo:bcc8582f-3f6d-4c85-b7bf-b15ffadd1d0e:0',
      opportunityId: 'bidsandtenders:nanaimo:bcc8582f-3f6d-4c85-b7bf-b15ffadd1d0e', opportunityDescription: '4389 - Supply and Deliver Mid-Size Electric Vehicles',
      opportunityType: 'Request for Proposal', issuingOrganization: 'City of Nanaimo', issuingLocation: 'Nanaimo', noticeNumber: '4389',
      successfulSupplier: 'Eaves Motor Sales', awardDate: '2026-11-06', durationMonths: 12, contractEndEstimate: '2027-11-06',
      contractValueText: null, currency: null, contactEmail: null, awardeePublished: true, closingAt: '2026-10-21T15:00:00-07:00',
      sourceUrl: 'https://nanaimo.bidsandtenders.ca/Module/Tenders/en/Tender/Detail/bcc8582f-3f6d-4c85-b7bf-b15ffadd1d0e',
    });
    expect(JSON.stringify(records)).not.toMatch(/example\.invalid|PrimaryContact|withheld|"Description"/);
    expect(buildContractAwardImportKey(records[0])).toBe('bidsandtenders:award-v2:id:nanaimo%3Abcc8582f-3f6d-4c85-b7bf-b15ffadd1d0e%3A0');
  });

  it('keeps a published value and a second awardee, and saves an award with no supplier when none is named', () => {
    const html = btFixture('nanaimo-awarded-detail.html');
    const row = JSON.parse(btFixture('nanaimo-Awarded.json')).data[0];
    const store = 'proxyId:"Awarded"', at = html.indexOf('PagingMemoryProxy(', html.indexOf(store)) + 'PagingMemoryProxy('.length;
    const second = '{"CompanyName":"Second &amp; Co","PrimaryContact":"X","Email":"x@example.invalid","Country":"Canada","ProvinceState":"British Columbia","Address1":"1 Main St","City":"Victoria","PostalCode":"V8W 1A1","SubmissionName":"Submission 2","Value":"$12,345.00","AwardedSort":1},';
    const two = bidsAwards.awardRecords(row, portal('nanaimo'), bidsAwards.parseAwardedNotice(html.slice(0, at + 1) + second + html.slice(at + 1))!);
    expect(two.map(record => [record.sourceAwardId.split(':').at(-1), record.successfulSupplier, record.contractValueText])).toEqual([['0', 'Second & Co', '$12,345.00'], ['1', 'Eaves Motor Sales', null]]);
    expect(JSON.stringify(two)).not.toContain('example.invalid');
    const none = bidsAwards.awardRecords(row, portal('nanaimo'), bidsAwards.parseAwardedNotice(html.replace(store, 'proxyId:"Removed"'))!);
    expect(none).toHaveLength(1);
    expect(none[0]).toMatchObject({ successfulSupplier: null, supplierAddress: null, awardeePublished: false, awardDate: '2026-11-06' });
  });

  it('reads printed dates only when the weekday matches', () => {
    expect(bidsAwards.bidsAndTendersDay('Fri Nov 6, 2026 (YST)')).toBe('2026-11-06');
    expect(bidsAwards.bidsAndTendersDay('Tue Sep 8, 2026 2:00:00 PM (YST)')).toBe('2026-09-08');
    expect(bidsAwards.bidsAndTendersDay('Mon Nov 6, 2026 (YST)')).toBeUndefined();
    expect(bidsAwards.bidsAndTendersDay('')).toBeUndefined();
  });
});

describe('contract term', () => {
  it('derives active, expiring-soon and ended from the published end date', () => {
    expect(contractTerm({ contractStart: '2026-04-17', contractEnd: '2027-06-05' }, '2026-11-28')).toEqual({ status: 'active', start: '2026-04-17', end: '2027-06-05', estimated: false, daysLeft: 189 });
    expect(contractTerm({ contractEnd: '2027-01-31' }, '2026-11-28').status).toBe('expiring-soon');
    expect(contractTerm({ contractEnd: '2026-11-27' }, '2026-11-28')).toMatchObject({ status: 'ended', daysLeft: -1 });
    expect(contractTerm({ contractEnd: '2027-06-05', contractCancelled: true }, '2026-11-28').status).toBe('cancelled');
    expect(contractTerm({ contractEnd: '2027-06-05', contractTerminated: true }, '2026-11-28').status).toBe('ended');
  });
  it('uses an estimate only when no end is published, and says so; no dates means unknown', () => {
    expect(contractTerm({ contractEndEstimate: '2027-11-06' }, '2026-11-28')).toMatchObject({ status: 'active', end: '2027-11-06', estimated: true });
    expect(contractTerm({ contractEnd: '2026-12-01', contractEndEstimate: '2030-01-01' }, '2026-11-28')).toMatchObject({ status: 'expiring-soon', estimated: false });
    expect(contractTerm({}, '2026-11-28').status).toBe('unknown');
    expect(contractTerm({ contractEnd: '2100-02-30' }, '2026-11-28').status).toBe('unknown');
  });
  it('adds months, clamping to the end of the month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-11-06', 12)).toBe('2027-11-06');
    expect(addMonths('2026-11-06', -1)).toBeNull();
    expect(addMonths('not a date', 1)).toBeNull();
  });
  it('leaves awards without a term (BC Bid) exactly as normalized before', () => {
    const bcBid = { opportunityId: 'BC-1', opportunityDescription: 'Road works', opportunityType: null, issuingOrganization: 'Ministry', issuingLocation: null,
      contractNumber: 'C-1', contactEmail: null, contractValueText: '$10', currency: null, successfulSupplier: 'Acme', supplierAddress: null, awardDate: '2026-01-02', justification: null };
    expect(Object.keys(normalizeContractAwardImportRecord(bcBid))).not.toContain('contractStart');
    expect(normalizeContractAwardImportRecord({ ...bcBid, contractStart: ' 2026-01-02 ', contractEnd: '2027-01-01' })).toMatchObject({ contractStart: '2026-01-02', contractEnd: '2027-01-01' });
  });
});
