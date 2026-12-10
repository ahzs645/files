// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ResultRow, type ResultRowData } from '../zoer/dashboard/procurement/ResultRow';
import { todayLayout } from '../zoer/dashboard/review-workspace/today-data';
import { profileSelectable, readOnlyDefaultProfile } from '../zoer/dashboard/review-workspace/profile-types';
import { gridTable } from '../zoer/dashboard/bid-columns';

const AS_OF = Date.parse('2026-10-18T16:00:00Z');
const row: ResultRowData = { id: 'o1', kind: 'opportunity', title: 'Roof replacement', buyer: 'City of Prince George', deadline: '2026-11-01', sourceId: 'bc-bid', status: 'Open', starred: 1 };
const card = (writes: boolean, data: ResultRowData = row, extra: Partial<Parameters<typeof ResultRow>[0]> = {}) => renderToStaticMarkup(<ResultRow row={data} asOf={AS_OF} writes={writes} checked={false} open={false} onCheck={() => {}} onOpen={() => {}} {...extra} />);
const plain = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('opportunity cards', () => {
  it('drops the selection checkbox without writes and keeps a small read-only star', () => {
    const html = card(false);
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain('aria-label="Shortlisted"');
    expect(card(false, { ...row, starred: 0 })).not.toContain('Shortlisted');
    expect(card(true)).toContain('type="checkbox"');
    // With writes the star is the page's own toggle button, not the read-only mark.
    expect(card(true)).not.toContain('pc-star-mark');
  });
  it('reads as one meta line: when · source · status, with the type only when it is not an opportunity', () => {
    const text = card(false).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Closes Sun, Nov 1 · 14 days left · BC Bid · Open');
    expect(text).not.toContain('Opportunity');
    expect(text).not.toContain('date only');
    expect(card(false, { ...row, kind: 'award', deadline: '2026-09-03', status: null }).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('Awarded Sep 3 · BC Bid · Awarded');
  });
  it('adds the opportunity type, the source ID (quieter) and what is known about documents; Open is not repeated under the Open filter', () => {
    const html = card(false, { ...row, type: 'Request for Proposal (BPS)', externalId: '235846', sourceKey: 'bc-bid:BCB-1' }, { documents: { checked: true, hasLinks: true, downloaded: 3 } });
    expect(plain(html)).toContain('Closes Sun, Nov 1 · 14 days left · Request for Proposal (BPS) · BC Bid · 235846 · Open · 3 files saved');
    expect(html).toContain('class="pc-row-ref"');
    // The plugin's own `source:site:slug` key is not shown as an ID.
    expect(plain(card(false, { ...row, externalId: 'slug', sourceKey: 'municipal-sites:rdn:slug' }))).not.toContain('slug');
    expect(plain(card(false, row, { openScope: true }))).not.toContain(' Open');
    // A notice the deadline closed keeps its chip even in the Open list.
    expect(card(false, { ...row, deadline: '2026-10-13' }, { openScope: true }).match(/pc-row-status/g)).toHaveLength(1);
    expect(plain(card(false, row, { documents: { checked: true, hasLinks: true, downloaded: 0 } }))).toContain('Documents listed');
    expect(plain(card(false, row, { documents: { checked: true, hasLinks: false, downloaded: 0 } }))).toContain('No documents listed');
    expect(plain(card(false, row, { documents: { checked: false, hasLinks: false, downloaded: 0 } }))).not.toContain('documents');
  });
  it('names the place once when it is the buyer, shows one status chip on every row, and does not call a notice the source closed early "Closes …"', () => {
    const text = (data: ResultRowData) => card(false, data).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text({ ...row, buyer: 'Capital Regional District', region: 'Capital Regional District' })).not.toContain('Capital Regional District · Capital Regional District');
    expect(text({ ...row, region: 'Prince George' })).toContain('City of Prince George · Prince George');
    expect(text({ ...row, status: 'Closed' })).toContain('Closing date Sun, Nov 1 · 14 days left · BC Bid · Closed');
    expect(text({ ...row, status: 'Closed', deadline: '2026-10-13' })).toContain('Closed Oct 13 · BC Bid · Closed');
    // A source that still says "Open" after the deadline, an award status and a blank status each get one chip too.
    expect(text({ ...row, status: 'Open', deadline: '2026-10-13' })).toContain('Closed Oct 13 · BC Bid · Closed');
    expect(text({ ...row, status: 'Awarded', deadline: '2026-10-13' })).toContain('BC Bid · Awarded');
    expect(text({ ...row, status: null, deadline: '2026-10-13' })).toContain('BC Bid · Closed');
    for (const status of ['Open', 'Closed', 'Awarded', 'Cancelled', null]) expect(card(false, { ...row, status }).match(/pc-row-status/g)).toHaveLength(1);
  });
});

describe('Home in review mode', () => {
  it('shows new notices and alert checks only on hosts that collect', () => {
    expect(todayLayout({ collection: true })).toEqual({ newSince: true, alerts: true });
    expect(todayLayout({ collection: false })).toEqual({ newSince: false, alerts: false });
  });
  it('offers "Assess as" only when a read-only copy has a real choice', () => {
    expect(profileSelectable(true, 0)).toBe(true);
    expect(profileSelectable(false, 0)).toBe(false);
    expect(profileSelectable(false, 1)).toBe(false);
    expect(profileSelectable(false, 2)).toBe(true);
    expect(readOnlyDefaultProfile(false, ['only'])).toBe('only');
    expect(readOnlyDefaultProfile(true, ['only'])).toBeNull();
    expect(readOnlyDefaultProfile(false, ['a', 'b'])).toBeNull();
  });
});

describe('award history table', () => {
  const names = (kind: 'award' | 'opportunity', caps: { writes: boolean; surface: string }) => { const { table, hidden } = gridTable(kind, caps); return table.columns.map(column => column.name).filter(name => !hidden.includes(name)); };
  it('opens on five columns in Societyer and leaves out Star without writes', () => {
    expect(names('award', { writes: false, surface: 'societyer' })).toEqual(['opportunityDescription', 'buyer', 'successfulSupplier', 'contractValue', 'awardDate']);
    expect(gridTable('award', { writes: false, surface: 'societyer' }).table.columns.some(column => column.name === 'starred')).toBe(false);
    // The other columns stay in the table for the column picker.
    expect(gridTable('award', { writes: false, surface: 'societyer' }).table.columns.map(column => column.name)).toContain('contractNumber');
    // Zoer adds Source (several sources) and the Shortlist toggle; the other columns wait in the picker.
    expect(names('award', { writes: true, surface: 'zoer' })).toEqual(['starred', 'opportunityDescription', 'buyer', 'successfulSupplier', 'contractValue', 'awardDate', 'sourceId']);
    expect(gridTable('award', { writes: true, surface: 'zoer' }).table.columns.map(column => column.name)).toEqual(expect.arrayContaining(['contractNumber', 'currency', 'sourceUrl']));
    // Opportunities read Opportunity, Buyer, Type, Closing date, Source (then Status); the ID and the raw issuer wait in Columns.
    expect(names('opportunity', { writes: false, surface: 'zoer' })).toEqual(['description', 'buyer', 'type', 'closingDate', 'sourceId', 'status']);
    expect(gridTable('opportunity', { writes: true, surface: 'zoer' }).hidden).toEqual(expect.arrayContaining(['opportunityId', 'issuedBy']));
  });
});
