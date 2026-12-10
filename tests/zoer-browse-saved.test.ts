import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { savedFilterNotes, savedStatusScope, statusMenuOptions, uniqueStatuses } from '../zoer/dashboard/procurement/browse-saved';
import { validateProcurementFilters, type ProcurementFilters } from '../zoer/dashboard/procurement/state-contract';
import { metadataPredicates } from '../zoer/dashboard/procurement/metadata-filter';

const base: ProcurementFilters = { source: '', kind: 'opportunity', search: '', region: '', category: '', classification: '', buyer: '', supplier: '', deadline: 'all', shortlist: false, exclude: '', place: '' };

describe('Status menu choices', () => {
  it('offers one "Source says" choice per status whatever its case, without Open or a named lifecycle state', () => {
    expect(statusMenuOptions(['Open', 'Closed', 'Processing', 'processing', 'Awarded', 'Completed', 'CLOSED', 'Cancelled', 'Unknown', 'active'], '')).toEqual(['Processing', 'Completed', 'Unknown']);
  });
  it('keeps a status from the link, in its own spelling', () => {
    expect(statusMenuOptions(['Processing'], 'Closed')).toEqual(['Closed', 'Processing']);
    expect(statusMenuOptions(['Processing'], 'PROCESSING')).toEqual(['PROCESSING']);
  });
  it('lists each source status once in More filters', () => {
    expect(uniqueStatuses([['Closed', 'Closed'], ['closed', 'closed'], ['Open', 'Open']])).toEqual([['Closed', 'Closed'], ['Open', 'Open']]);
  });
  it('matches a source status in any case', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE records(id TEXT, data TEXT)');
    for (const [id, status] of [['a', 'Processing'], ['b', 'PROCESSING'], ['c', 'Open']]) db.prepare('INSERT INTO records VALUES (?, ?)').run(id, JSON.stringify({ status }));
    const where = metadataPredicates({ status: 'processing' });
    expect(db.prepare(`SELECT id FROM records WHERE ${where.sql} ORDER BY id`).all(...where.parameters).map(row => row.id)).toEqual(['a', 'b']);
    db.close();
  });
});

describe('saved searches keep the status and AI tag', () => {
  it('stores Open or a lifecycle state, and nothing for a source status or Any status', () => {
    expect(savedStatusScope(true, undefined)).toBe('open');
    expect(savedStatusScope(false, 'closed')).toBe('closed');
    expect(savedStatusScope(false, undefined)).toBeUndefined();
    expect(savedStatusScope(false, 'whatever')).toBeUndefined();
  });
  it('validates the new fields and keeps older searches unchanged', () => {
    expect(validateProcurementFilters({ ...base, statusScope: 'open', aiLabel: 'Roofing' })).toMatchObject({ statusScope: 'open', aiLabel: 'Roofing' });
    expect(validateProcurementFilters(base)).not.toHaveProperty('statusScope');
    expect(validateProcurementFilters(base)).not.toHaveProperty('aiLabel');
    expect(() => validateProcurementFilters({ ...base, statusScope: 'soon' })).toThrow('Invalid saved status');
    expect(() => validateProcurementFilters({ ...base, aiLabel: 'x'.repeat(201) })).toThrow('AI tag');
  });
  it('says what is saved but not used by alerts, and which filters are not saved', () => {
    expect(savedFilterNotes({ review: [], hidden: false })).toEqual([]);
    expect(savedFilterNotes({ statusScope: 'open', review: [], hidden: false })).toEqual(['Saving keeps the status “Open”, and opening the search applies it. Alerts don’t use it yet, so an alert for this search can also list notices in other statuses.']);
    const notes = savedFilterNotes({ statusScope: 'closed', aiLabel: 'Roofing', review: ['Work fit: Strong'], hidden: true });
    expect(notes[0]).toBe('Saving keeps the status “Closed” and the AI tag “Roofing”, and opening the search applies them. Alerts don’t use them yet, so an alert for this search can also list notices in other statuses or without that tag.');
    expect(notes.slice(1)).toEqual(['Not saved: Work fit: Strong. Review filters stay on this page only.', 'Saved searches and alerts always leave out hidden notices.']);
  });
});
