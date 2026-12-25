import { describe, expect, it, vi } from 'vitest';

vi.mock('../zoer/dashboard/procurement/display', () => ({ sourceName: (id: string) => id, sql: async () => [] }));
const { sourceSummary, SOURCE_SUMMARY_KEYS } = await import('../zoer/dashboard/procurement/source-summary');
const { when } = await import('../zoer/dashboard/format');

const NOW = Date.parse('2026-11-27T22:00:00Z');
const run = (extra: Record<string, unknown>) => ({ runId: 'r1', actionId: 'scrape.full', status: 'succeeded', createdAt: '2026-11-26T14:00:00Z', finishedAt: '2026-11-26T14:39:00Z', input: {}, ...extra });

describe('one source summary for Operations › Overview and Operations › Sources', () => {
  it('reads every BC Bid checkpoint, so a browser check on current opportunities is "Needs attention" on both pages', () => {
    expect(SOURCE_SUMMARY_KEYS).toEqual(expect.arrayContaining(['checkpoint:full', 'checkpoint:awards', 'checkpoint:awards:recent']));
    const entries = [{ key: 'checkpoint:full', value: { error: 'BC Bid asked for a browser check', phase: 'list' } }];
    const summary = sourceSummary('bc-bid', { entries, runs: [run({ actionId: 'scrape.awards' })] as any, schedules: [], now: NOW });
    expect(summary.status).toEqual({ tone: 'warn', text: 'Needs attention' });
    expect(summary.schedule).toMatchObject({ text: 'Not scheduled' });
  });

  it('dates a browser-sites collection by its newest site, with the older whole-run date as a note', () => {
    const state = { version: 1, status: 'incomplete', lastSuccessAt: '2026-11-18T21:59:00Z', error: { code: 'portals_skipped' },
      attempt: { startedAt: '2026-11-26T08:00:00Z', portals: ['a', 'b'] },
      portals: { a: { status: 'complete', lastSuccessAt: '2026-11-26T08:23:00Z', attemptStartedAt: '2026-11-26T08:00:00Z' }, b: { status: 'not-run', error: { code: 'outside_hours' }, attemptStartedAt: '2026-11-26T08:00:00Z' } } };
    const summary = sourceSummary('browser-sites', { entries: [{ key: 'procurement:source:browser-sites:collection', value: state }], schedules: [], now: NOW });
    expect(summary.last.text).toBe(when('2026-11-26T08:23:00Z', NOW));
    expect(summary.last.note).toContain(`all 2 last ${when('2026-11-18T21:59:00Z', NOW)}`);
  });

  it('says Loading or Unknown while reads are pending or failed, never "Not collected"', () => {
    expect(sourceSummary('canadabuys', { entries: undefined, now: NOW })).toMatchObject({ status: { text: 'Loading…' }, last: { text: 'Loading…' }, schedule: 'Loading…' });
    expect(sourceSummary('bidsandtenders', { entries: undefined, entriesError: true, schedulesError: true, now: NOW })).toMatchObject({ status: { text: 'Unknown' }, last: { text: 'Unknown' }, schedule: 'Unknown' });
  });
});

describe('browser sites outside their visiting hours', () => {
  it('says the window is open now instead of naming tomorrow while it is open', async () => {
    const { inVisitWindow } = await import('../zoer/dashboard/procurement/browser-source-overview');
    expect(inVisitWindow('1400-1600', Date.parse('2026-11-27T15:00:00Z'))).toBe(true);
    expect(inVisitWindow('1400-1600', Date.parse('2026-11-27T16:00:00Z'))).toBe(false);
    expect(inVisitWindow('2300-0100', Date.parse('2026-11-28T00:30:00Z'))).toBe(true);
    expect(inVisitWindow('2300-0100', Date.parse('2026-11-27T22:00:00Z'))).toBe(false);
  });
});

describe('Operations › Overview: a count that is still loading or failed is not a missing step', () => {
  it('lists extraction and the failure queue as not known yet', async () => {
    const { setupChecklist } = await import('../zoer/dashboard/procurement/status-checklist');
    const { needsYou } = await import('../zoer/dashboard/procurement/overview-data');
    const list = setupChecklist({ browsers: undefined, rows: [], gap: undefined, extractionUnknown: 'Could not be read', failuresUnknown: 'Loading…' });
    const overview = needsYou(list.steps);
    expect(overview.unknown.map(step => [step.id, step.status])).toEqual(expect.arrayContaining([['extraction', 'Could not be read'], ['failures', 'Loading…']]));
    expect(setupChecklist({ browsers: undefined, rows: [], gap: undefined }).steps.some(step => step.id === 'extraction')).toBe(false);
  });
});

describe('schedules on: one count', () => {
  it('the checklist summary and the grouped list count the same schedules as on', async () => {
    const { scheduleSummary } = await import('../zoer/dashboard/procurement/schedule-state');
    const { scheduleSections } = await import('../zoer/dashboard/procurement/overview-data');
    const rows = [{ actionId: 'a', enabled: true }, { actionId: 'b', enabled: false }, { actionId: 'c', enabled: false, error: 'The scheduled action, permissions or settings changed.' },
      { actionId: 'd', enabled: true, state: 'needs_attention', error: 'Scheduled action, permissions or settings changed.' }] as any[];
    expect(scheduleSummary(rows, NOW).on).toBe(scheduleSections(rows, NOW).on.length);
  });
});

describe('Operations › Overview: sources and the list above them agree', () => {
  const full = { id: 'full', actionId: 'scrape.full', status: 'succeeded', createdAt: '2026-11-26T14:00:00Z', completedAt: '2026-11-26T14:39:00Z' };
  const downloads = Array.from({ length: 30 }, (_, i) => run({ runId: `d${i}`, actionId: 'documents.download.queue' }));
  it('finds a full scrape that hourly downloads pushed out of the shared run list', () => {
    const summary = sourceSummary('bc-bid', { entries: [], runs: downloads as any, captureRuns: [full] as any, schedules: [], now: NOW });
    expect(summary).toMatchObject({ status: { tone: 'good', text: 'Collected' }, problem: false });
    expect(summary.last.text).toBe(when(full.completedAt, NOW));
  });
  it('lists a failed source under Needs you, and leaves out sources never collected or continuing by themselves', async () => {
    const { needsPerson } = await import('../zoer/dashboard/procurement/source-overview');
    const { sourcesStep } = await import('../zoer/dashboard/procurement/status-checklist');
    const { needsYou } = await import('../zoer/dashboard/procurement/overview-data');
    const state = (status: string, code?: string) => ({ status, error: code ? { code } : null, portals: {} }) as any;
    expect([null, state('complete'), state('incomplete', 'time_budget'), state('incomplete', 'portals_skipped'), state('paused')].map(needsPerson)).toEqual([false, false, false, false, false]);
    expect([state('failed', 'http'), state('incomplete', 'waiting_for_user'), state('incomplete', 'portals_failed')].map(needsPerson)).toEqual([true, true, true]);
    const failed = sourceSummary('bc-bid', { entries: [], captureRuns: [{ ...full, status: 'failed' }] as any, schedules: [], now: NOW });
    const rows = [{ name: 'BC Bid', status: failed.status.text, last: failed.last.text, problem: failed.problem }, { name: 'CanadaBuys', status: 'Not collected', last: 'Not recorded', problem: sourceSummary('canadabuys', { entries: [], now: NOW }).problem }];
    expect(needsYou([sourcesStep(rows)!]).needs).toMatchObject([{ id: 'sources', title: 'BC Bid', status: failed.status.text, owner: { to: '/sources' } }]);
    expect(needsYou([sourcesStep([{ ...rows[0], problem: false }])!])).toMatchObject({ needs: [], clear: [{ id: 'sources' }] });
    expect(sourcesStep(undefined)).toBeNull();
  });
});
