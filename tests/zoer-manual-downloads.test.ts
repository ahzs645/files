// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { publisherNotices, publisherTask, REASON_FILTERS, signInOrigin } from '../zoer/dashboard/procurement/manual-downloads';

const NOW = Date.parse('2026-12-01T20:00:00Z');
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

  it('opens the matched bids&tenders notice instead of the portal it was found through', () => {
    const portal = [{ id: 'opportunity:4', title: 'Landfill', closingDate: '2026-12-09', status: 'Open', number: '26-0409',
      data: receipt('opportunity:4', [{ url: 'https://victoria.bidsandtenders.ca/Module/Tenders/en/Home/BidsHomepage', state: 'manual', recordId: BT_RECORD }]) }];
    expect(publisherNotices(portal, linked, saved, NOW)[0].pages[0]).toMatchObject({ url: BT, kind: 'notice', recordId: BT_RECORD });
  });

  it('asks the AI for the unsaved files with the saved account, the target record and a stop when the account needs setup', () => {
    const [notice] = publisherNotices(receipts, linked, saved, NOW);
    const task = publisherTask(notice, notice.pages[0]);
    expect(task).toContain('zoer_search_accounts (origin https://victoria.bidsandtenders.ca)');
    expect(task).toContain(`recordId ${BT_RECORD}`);
    expect(task).toContain(`Specs.pdf → attachmentUrl ${file(1)}`);
    expect(task).not.toContain('Drawings.pdf');
    expect(task).toMatch(/stop and tell me exactly what the site asks for/);
    expect(task.length).toBeLessThanOrEqual(4000);
    // Bonfire files go on the BC Bid notice itself, signed in on the buyer's Bonfire page.
    const bonfire = publisherTask({ id: 'opportunity:1', title: 'Closed bridge', number: 'B-1' }, { url: 'https://saanich.bonfirehub.ca/opportunities/123', label: 'Bonfire', kind: 'notice', state: 'manual', files: [] });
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

import { candidatesFor, listedNames, matchBatch, normalName } from '../zoer/dashboard/procurement/batch-match';
import type { ManualFile } from '../zoer/dashboard/procurement/manual-downloads';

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
});
