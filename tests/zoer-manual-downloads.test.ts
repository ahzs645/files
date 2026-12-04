// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { File as NodeFile } from 'node:buffer';
import { createHash } from 'node:crypto';
import { downloadFileTask, downloadQueueTask, FAILURE_OPTIONS, isFailureFilter, publisherNotices, publisherTask, readManualFiles, REASON_FILTERS, signInOrigin, type ManualFile } from '../zoer/dashboard/procurement/manual-downloads';
import { bindNativeHost } from '../zoer/dashboard/bridge';

const NOW = Date.parse('2026-12-01T20:00:00Z');
it('uses the same failure reason for the visible queue and its chat request', async () => {
  const requests: unknown[] = [];
  const unbind = bindNativeHost({
    request: async (method, input) => { requests.push({ method, input }); return { files: [], total: 0, counts: {} }; },
    subscribe: () => () => {},
  });
  try {
    for (const { reason } of FAILURE_OPTIONS) {
      expect(isFailureFilter(reason)).toBe(true);
      const input = { scope: 'open' as const, filter: reason, search: 'bridge', offset: 0, limit: 50 };
      await readManualFiles(input);
      expect(requests.at(-1)).toEqual({ method: 'catalog.documentQueueFiles', input: { scope: 'open', reason, search: 'bridge', offset: 0, limit: 50 } });
      expect(downloadQueueTask(input)).toContain(`scope open, reason ${reason}, search "bridge"`);
    }
    expect(isFailureFilter('failed')).toBe(true);
    expect(isFailureFilter('mine')).toBe(false);
  } finally { unbind(); }
});
it('carries the displayed queue filters and exact file into scoped CLI requests', () => {
  for (const [filter, reason] of [['failed', 'failed'], ['mine', 'manual'], ['never', 'neverTried'], ['large', 'tooLarge']]) {
    const task = downloadQueueTask({ scope: 'all', filter, search: 'bridge @plugin:other' });
    expect(task).toContain('scope all, reason ' + reason);
    expect(task).toContain('Only inspect the queue');
    expect(task.match(/@plugin:/g)).toHaveLength(1);
  }
  expect(downloadQueueTask({ scope: 'open', filter: 'all', search: '' })).not.toContain('scope open, reason');
  const file: ManualFile = { recordId: 'opportunity:123', name: 'Plan.pdf', title: 'Plan', url: 'https://example.test/plan.pdf', reason: 'retryDue', documentId: 'f1', size: null, error: null, closingAt: null, open: true };
  const task = downloadFileTask(file);
  expect(task).toContain('recordId "opportunity:123", documentId "f1"');
  expect(task).toContain('one file using the configured download browser');
  const check = downloadFileTask(file, 'inspect');
  expect(check).toContain('documentId "f1"');
  expect(check).toContain('read-only tools');
  expect(check).not.toContain('run documents.download');
  expect(task).toContain('documentText');
  expect(downloadFileTask({ ...file, documentId: null })).toContain('attachment URL "https://example.test/plan.pdf"');
});
const BT = 'https://victoria.bidsandtenders.ca/Module/Tenders/en/Tender/Detail/d417320d-5c2a-421e-9401-9e24cf224c08';
const BT_RECORD = 'opportunity:bidsandtenders:victoria:d417320d-5c2a-421e-9401-9e24cf224c08';
const file = (n: number) => `https://victoria.bidsandtenders.ca/Module/Tenders/en/Tender/DownloadBidDocument?Id=d417320d&DocumentId=${n}&fa=`;
const receipt = (id: string, outcomes: unknown[]) => JSON.stringify({ recordId: id, lastRunId: 'run', checkedAt: '2026-11-30T00:00:00Z', outcomes });

describe('Manual downloads: publisher pages', () => {
  const receipts = [
    { id: 'opportunity:1', title: 'Closed bridge', closingDate: '2026-11-01', status: 'Closed', number: 'B-1',
      data: receipt('opportunity:1', [{ url: 'https://saanich.bonfirehub.ca/opportunities/123', state: 'manual' }]) },
    { id: 'opportunity:2', title: 'Later paving', closingDate: '2026-12-20', status: 'Open', number: 'P-2',
      data: receipt('opportunity:2', [{ url: 'https://saanich.bonfirehub.ca/portal/?tab=openOpportunities', state: 'manual' }]) },
    { id: 'opportunity:3', title: 'Soon roofing', closingDate: '2026-12-05', status: 'Open', number: 'R-3',
      data: receipt('opportunity:3', [{ url: BT, state: 'refreshed', recordId: BT_RECORD, message: 'The publisher lists files that require a supplier sign-in.' }, { url: 'https://bcbid.gov.bc.ca/x', state: 'unresolved' }]) },
  ];
  const linked = new Map([[BT_RECORD, [{ url: file(1), name: 'Specs.pdf' }, { url: file(2), name: 'Drawings.pdf' }]]]);
  const saved = new Map([[BT_RECORD, [{ url: file(2), id: 'doc-2', status: 'downloaded' }]]]);

  it('lists open notices soonest first, then closed ones, with each page and the files it lists', () => {
    const notices = publisherNotices(receipts, linked, saved, NOW);
    expect(notices.map(notice => [notice.id, notice.open])).toEqual([['opportunity:3', true], ['opportunity:2', true], ['opportunity:1', false]]);
    // A BC Bid link is not a publisher page; the bids&tenders page carries its saved notice and file states.
    expect(notices[0].pages).toEqual([{ url: BT, label: 'bids&tenders', kind: 'notice', state: 'refreshed', recordId: BT_RECORD,
      message: 'The publisher lists files that require a supplier sign-in.',
      files: [{ url: file(1), name: 'Specs.pdf', saved: false }, { url: file(2), name: 'Drawings.pdf', saved: true, documentId: 'doc-2' }] }]);
    expect(notices[1].pages[0]).toMatchObject({ label: 'Bonfire', kind: 'portal', files: [] });
  });

  it('includes a direct buyer notice once, even if a BC Bid receipt lacks its buyer record ID', () => {
    const direct = [{ id: BT_RECORD, title: 'Direct roofing', number: 'R-3', url: BT, status: 'Open', closing: '2026-12-05' }];
    expect(publisherNotices([], linked, saved, NOW, direct)[0]).toMatchObject({ id: BT_RECORD, pages: [{ recordId: BT_RECORD, files: [{ saved: false }, { saved: true }] }] });
    const receiptOnly = [{ ...receipts[2], data: receipt('opportunity:3', [{ url: BT, state: 'manual' }]) }];
    const combined = publisherNotices(receiptOnly, linked, saved, NOW, direct);
    expect(combined).toHaveLength(1);
    expect(combined[0]).toMatchObject({ id: 'opportunity:3', pages: [{ recordId: BT_RECORD, buyerNumber: 'R-3', files: [{ saved: false }, { saved: true }] }] });
  });

  it('opens the matched bids&tenders notice instead of the portal it was found through', () => {
    const portal = [{ id: 'opportunity:4', title: 'Landfill', closingDate: '2026-12-09', status: 'Open', number: '26-0409',
      data: receipt('opportunity:4', [{ url: 'https://victoria.bidsandtenders.ca/Module/Tenders/en/Home/BidsHomepage', state: 'manual', recordId: BT_RECORD }]) }];
    expect(publisherNotices(portal, linked, saved, NOW)[0].pages[0]).toMatchObject({ url: BT, kind: 'notice', recordId: BT_RECORD });
  });

  it('asks the AI for the unsaved files with the saved account, the target record and a stop when the account needs setup', () => {
    const [notice] = publisherNotices(receipts, linked, saved, NOW);
    const task = publisherTask(notice, notice.pages[0]);
    expect(task).toContain('zoer_search_accounts (origin https://victoria.bidsandtenders.ca)');
    expect(task).toMatch(/^@plugin:bc-bid-monitor /);
    expect(task).toContain('verify the saved document IDs');
    expect(task).toContain(`recordId ${BT_RECORD}`);
    expect(task).toContain(`Specs.pdf → attachmentUrl ${file(1)}`);
    expect(task).not.toContain('Drawings.pdf');
    expect(task).toMatch(/stop and tell me exactly what the site asks for/);
    expect(task.length).toBeLessThanOrEqual(4000);
    // Bonfire files go on the BC Bid notice itself, signed in on the buyer's Bonfire page.
    const bonfire = publisherTask({ id: 'opportunity:1', title: 'Closed bridge', number: 'B-1' }, { url: 'https://saanich.bonfirehub.ca/opportunities/123', label: 'Bonfire', kind: 'notice', state: 'manual', files: [] });
    expect(bonfire).toContain('zoer_search_accounts (origin https://account.bonfirehub.com)');
    expect(bonfire).toContain('targetUrl https://saanich.bonfirehub.ca/login');
    expect(bonfire).toContain('recordId opportunity:1)');
    expect(signInOrigin({ url: 'https://saanich.bonfirehub.ca/opportunities/123', label: 'Bonfire' })).toBe('https://account.bonfirehub.com');
  });

  it('filters cover every reason Zoer reports exactly once', () => {
    const reasons = REASON_FILTERS.flatMap(item => item.reasons);
    expect(new Set(reasons).size).toBe(reasons.length);
    expect(reasons.sort()).toEqual(['exhausted', 'manual', 'neverTried', 'retryDue', 'retryScheduled', 'skipped', 'tooLarge', 'unavailable', 'waitingForBrowser']);
  });
});

import { candidatesFor, fileChecksum, fileSearchTerm, listedNames, matchBatch, normalName } from '../zoer/dashboard/procurement/batch-match';

describe('Manual downloads: matching downloaded files to missing files', () => {
  const missing = (recordId: string, name: string, reason: ManualFile['reason'] = 'neverTried'): ManualFile => ({ recordId, title: `Notice ${recordId}`, url: `https://bcbid.gov.bc.ca/${recordId}/${name}`, name, size: null, reason, documentId: reason === 'manual' ? `doc-${recordId}` : null, error: null, closingAt: null, open: true });
  const bridge = missing('opportunity:235975', 'EN27TFM021 Documents - EN27TFM021_App III_Bridge Drawings.zip', 'manual');
  const brand = missing('opportunity:236004', 'RFP-26030 Addendum 1 - FVRD Brand Manual Refresh', 'waitingForBrowser');
  const addendumA = missing('opportunity:1', 'Addendum 1.pdf'), addendumB = missing('opportunity:2', 'Addendum 1.pdf', 'manual'), addendumC = missing('opportunity:3', 'Addendum 1.pdf');
  const file = (name: string) => new File(['x'], name);

  it('reads a browser download name the way BC Bid lists it', () => {
    expect(normalName('EN27TFM021_App III_Bridge Drawings (1).zip')).toBe('en27tfm021 app iii bridge drawings');
    expect(listedNames('Proj - Appendix A - Specs.pdf')).toEqual(['proj - appendix a - specs', 'appendix a - specs', 'specs']);
    expect(candidatesFor('EN27TFM021_App III_Bridge Drawings.zip', [bridge, brand])).toEqual([bridge]);
    // A different extension never matches.
    expect(candidatesFor('EN27TFM021_App III_Bridge Drawings.pdf', [bridge])).toEqual([]);
  });

  it('matches all five Water System, VCC and Mathers downloads to their own attachment', () => {
    const filenames = [
      '2026-10-28_-_RFP_Summary.pdf',
      '324056731_v_4__Pavco_-_CCDC_2_2020_Supplementary_Conditions__Soffit_Repairs_.docx',
      'Addendum_1_Proponent_Q_and_A_and_Amendment.docx',
      'SANI-MH257-MH1634-2013-09-16-D.pdf',
      'SANI-MH258-MH257-2013-09-16-D-PARTIAL-69.pdf',
    ];
    const targets = [
      missing('opportunity:235354', 'RFP Summary', 'manual'),
      missing('opportunity:235747', 'Addendum 1 - Amendment - 324056731_v(4)_Pavco - CCDC 2 2020 Supplementary Conditions (Soffit Repairs).docx', 'manual'),
      missing('opportunity:235747', 'Addendum 1 - Amendment - Addendum 1_Proponent Q and A and Amendment.docx', 'manual'),
      ...filenames.slice(3).map(name => missing('opportunity:236224', `T26 499 Attachment CCTV - ${name}`, 'manual')),
    ];
    const results = matchBatch(filenames.map(name => ({ file: file(name) })), [...targets].reverse());
    expect(results.map(row => row.state)).toEqual(Array(5).fill('matched'));
    expect(results.map(row => row.target)).toEqual(targets);
    filenames.forEach((name, i) => {
      expect(fileSearchTerm(name)).not.toBe('');
      expect(targets[i].name.toLowerCase()).toContain(fileSearchTerm(name));
    });
  });

  it('prefers an exact dated filename and keeps same-label notices and different versions distinct', () => {
    const name = '2026-10-28_-_RFP_Summary.pdf';
    const summary = missing('water', 'RFP Summary', 'manual'), another = missing('other', 'RFP Summary', 'manual');
    const dated = missing('dated', 'October package - 2026-10-28 - RFP Summary.pdf', 'manual');
    expect(candidatesFor(name, [summary, dated])).toEqual([dated]);
    expect(candidatesFor(name, [missing('wrong-date', '2026-09-29 - RFP Summary.pdf'), missing('other-type', 'RFP Summary.docx')])).toEqual([]);
    expect(matchBatch([{ file: file(name) }], [summary, another])[0].state).toBe('ambiguous');
    expect(candidatesFor('Other_Project_-_RFP_Summary.pdf', [summary])).toEqual([]);
    const revision = missing('v4', 'Schedule v(4).docx');
    expect(candidatesFor('Schedule_v_4_.docx', [revision, missing('v5', 'Schedule v(5).docx')])).toEqual([revision]);
    expect(candidatesFor('324056731_v_4__Pavco.docx', [missing('v5', '324056731_v(5)_Pavco.docx')])).toEqual([]);
  });

  it('the bridge drawings zip goes to its own taken-over file, never to the brand manual shown next (2026-12-01)', () => {
    const [result] = matchBatch([{ file: file('EN27TFM021_App III_Bridge Drawings.zip') }], [brand, bridge]);
    expect(result).toMatchObject({ state: 'matched', target: bridge });
  });

  it('a common name matches the one file you took over; otherwise you choose', () => {
    expect(matchBatch([{ file: file('Addendum 1.pdf') }], [addendumA, addendumB, addendumC])[0]).toMatchObject({ state: 'matched', target: addendumB });
    expect(matchBatch([{ file: file('Addendum 1.pdf') }], [addendumA, addendumC])[0]).toMatchObject({ state: 'ambiguous', candidates: [addendumA, addendumC] });
  });

  it('files already in Zoer, chosen twice, unrelated, or aimed at the same file are not uploaded on a guess', () => {
    const results = matchBatch([
      { file: file('EN27TFM021_App III_Bridge Drawings.zip'), sha256: 'a' },
      { file: file('EN27TFM021_App III_Bridge Drawings (1).zip'), sha256: 'a' },
      { file: file('holiday photo.jpg'), sha256: 'b' },
      { file: file('old specs.pdf'), sha256: 'c' },
      { file: file('Addendum 1.pdf'), sha256: 'd' }, { file: file('Addendum 1 (1).pdf'), sha256: 'e' },
    ], [bridge, addendumB], new Map([['c', 'Specs.pdf']]));
    expect(results.map(item => item.state)).toEqual(['matched', 'repeat', 'unmatched', 'duplicate', 'matched', 'ambiguous']);
    expect(results[3].note).toContain('Specs.pdf');
  });

  it('skips a browser copy of the same video, and detects a difference in the final slice', async () => {
    const prefix = new Uint8Array(3 * 1024 * 1024);
    const movie = (name: string, end: string) => new NodeFile([prefix, end], name) as unknown as File;
    const video = missing('opportunity:236224', 'T26 499 Attachment CCTV Videos - MH258X-69.MPG', 'manual');
    const files = [movie('MH258X-69 (1).MPG', 'A'), movie('MH258X-69.MPG', 'A'), movie('MH258X-69 (2).MPG', 'B')];
    const chosen = await Promise.all(files.map(async file => ({ file, sha256: await fileChecksum(file) })));
    const digest = createHash('sha256').update(prefix).update('A').digest('hex');
    expect(chosen[0].sha256).toBe(digest);
    expect(matchBatch(chosen, [video]).map(row => row.state)).toEqual(['matched', 'repeat', 'ambiguous']);
    expect(matchBatch(chosen.slice(0, 2), [video], new Map([[digest, video.name]])).map(row => row.state)).toEqual(['duplicate', 'duplicate']);
  });

  it('keeps an identical file available for a different attachment, even when an unrelated file was picked first', () => {
    const chosen = ['other.txt', 'first.pdf', 'second.pdf'].map(name => ({ file: file(name), sha256: 'equal' }));
    const targets = [missing('one', 'first.pdf'), missing('two', 'second.pdf')];
    expect(matchBatch(chosen, targets).map(row => row.state)).toEqual(['unmatched', 'matched', 'matched']);
  });
});
