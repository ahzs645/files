// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ScheduleRow } from '../zoer/dashboard/procurement/schedule-state';

// The banner and the notice note read only the shared schedules query and the workspace snapshot (mocked here).
const shared = vi.hoisted(() => ({ schedules: undefined as any, model: undefined as any, checkpoint: { read: true, value: null as unknown }, caps: { collection: true, writes: true, ai: true } }));
vi.mock('../zoer/dashboard/bridge', () => ({ host: async () => ({}), subscribeHost: () => () => {}, guardHost: () => {}, bindNativeHost: () => () => {} }));
vi.mock('../zoer/dashboard/backend', () => ({ useWorkspace: () => ({ model: shared.model }), savedFullCheckpoint: () => shared.checkpoint }));
vi.mock('../zoer/dashboard/procurement/ScheduleControl', () => ({ useSchedules: () => ({ data: shared.schedules, error: null }) }));
vi.mock('../zoer/dashboard/capabilities', () => ({ useCapabilities: () => shared.caps }));
vi.mock('@zoer/plugin-ui/controls', () => ({ Btn: ({ children, size: _s, variant: _v, loading: _l, ...props }: any) => <button type="button" {...props}>{children}</button>, StatusBadge: undefined, EmptyState: undefined, ActionMenu: undefined, Tooltip: undefined, FilterChips: undefined }));

const { collectionHealth, lastFullCollection, staleAfterHours, amendmentsMayBeMissing, ageText } = await import('../zoer/dashboard/procurement/collection-health');
const { parsePosting, savedPosting, recoveryResult, searchInput, detailUrl } = await import('../zoer/dashboard/procurement/missed-posting');
const { applyScenario, scenarioFromHash, STALE_DAYS } = await import('../zoer/demo/scenarios');
const { CollectionHealthBanner, StaleFilesNote } = await import('../zoer/dashboard/procurement/CollectionHealth');

const NOW = Date.parse('2026-12-14T22:20:00Z'), H = 3_600_000;
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * H).toISOString();
const CHANGED = 'Scheduled action, permissions or settings changed. Review and save this schedule again.';
const on = (actionId: string, intervalHours: number, extra: Partial<ScheduleRow> = {}): ScheduleRow => ({ actionId, enabled: true, intervalHours, state: 'scheduled', lastStatus: 'succeeded', nextRunAt: iso(-2), ...extra });
const review = (actionId: string, intervalHours: number): ScheduleRow => ({ actionId, enabled: false, intervalHours, state: 'needs_attention', lastStatus: 'succeeded', error: CHANGED });
const full = (hoursAgo: number, status = 'succeeded', extra: object = {}) => ({ id: `full-${hoursAgo}-${status}`, actionId: 'scrape.full', status, createdAt: iso(hoursAgo + 3), completedAt: status === 'succeeded' ? iso(hoursAgo) : null, ...extra });
const health = (schedules: ScheduleRow[] | undefined, runs: any[] | undefined, extra: object = {}) => collectionHealth({ schedules, runs, checkpointRead: true, now: NOW, ...extra });

describe('BC Bid collection health', () => {
  it('reads current when discovery is scheduled and the last full collection is recent', () => {
    const result = health([on('scrape.full', 6), on('scrape.details', 24)], [full(10)]);
    expect(result).toMatchObject({ state: 'healthy', tone: 'good', staleAfter: 36, stale: false, problems: [] });
    expect(result.summary).toMatch(/^Last full collection .*\(10 hours ago\); on · every 6 hours\.$/);
  });

  it('uses about 36 hours for daily schedules and half an interval of grace for longer ones', () => {
    expect([staleAfterHours(6), staleAfterHours(24), staleAfterHours(48), staleAfterHours(168), staleAfterHours(undefined)]).toEqual([36, 36, 72, 252, 36]);
    expect(health([on('scrape.full', 24)], [full(40)]).problems.map(p => p.id)).toEqual(['stale']);
    expect(health([on('scrape.full', 168)], [full(200)]).state).toBe('healthy');
    expect(health([on('scrape.full', 168)], [full(260)]).problems.map(p => p.id)).toEqual(['stale']);
  });

  it('shows the update that stopped both discovery schedules, the age and what file counts cannot say', () => {
    const result = health([review('scrape.full', 6), review('scrape.details', 24), on('documents.download.queue', 6)], [full(15 * 24 + 13)]);
    expect(result.state).toBe('attention');
    expect(result.title).toBe('BC Bid collection is stale: last full collection 15 days ago');
    expect(result.problems.map(p => p.id)).toEqual(['full-review', 'stale', 'details-review']);
    expect(result.problems[0].text).toBe('Full collection (finds new postings and amendments) schedule needs review: a plugin update changed what this schedule is approved to run, so Zoer turned it off.');
    expect(result.reviewRows.map(row => row.actionId)).toEqual(['scrape.full', 'scrape.details']);
    expect(result.coverage).toMatch(/not in the catalog yet, so they are not counted as missing\.$/);
    expect(amendmentsMayBeMissing(result)).toBe(true);
  });

  it('flags a schedule a person turned off, a failed last run and a pending browser check', () => {
    expect(health([{ ...on('scrape.full', 24), enabled: false, state: 'off' }], [full(5)]).problems[0]).toMatchObject({ id: 'full-off', text: expect.stringContaining('turned off (was every day)') });
    expect(health([on('scrape.full', 24)], [full(1, 'failed', { error: 'Integration action exceeded its output limit' }), full(20)]).problems[0])
      .toMatchObject({ id: 'full-failed', text: expect.stringContaining('the last run failed (Integration action exceeded its output limit)') });
    expect(health([on('scrape.full', 24, { state: 'waiting_for_user', lastStatus: 'waiting_for_user' })], [full(5)]).problems[0].id).toBe('full-waiting');
    expect(health([on('scrape.full', 6), on('scrape.details', 24, { state: 'retrying', consecutiveFailures: 2, retryAt: iso(-1), lastStatus: 'failed' })], [full(5)]).problems.map(p => p.id)).toEqual(['details-failed']);
  });

  it('a details-only problem is attention, but does not say saved files miss amendments', () => {
    const result = health([on('scrape.full', 6), review('scrape.details', 24)], [full(3)]);
    expect(result.state).toBe('attention');
    expect(amendmentsMayBeMissing(result)).toBe(false);
  });

  it('distinguishes running, no evidence, unavailable and loading', () => {
    const running = full(0, 'running', { id: 'live' });
    expect(health([on('scrape.full', 6)], [running, full(50)])).toMatchObject({ state: 'running', tone: 'busy', stale: true });
    // A schedule that still needs review needs the person even while a run started by hand collects.
    expect(health([review('scrape.full', 6)], [running, full(50)]).state).toBe('attention');
    expect(health([on('scrape.full', 6)], [])).toMatchObject({ state: 'no-evidence', lastFullAt: null });
    expect(health([], []).summary).toMatch(/and none is scheduled/);
    expect(collectionHealth({ schedules: undefined, schedulesError: true, runs: [full(5)], checkpointRead: true, now: NOW }).state).toBe('unavailable');
    expect(collectionHealth({ schedules: undefined, runs: [full(5)], checkpointRead: true, now: NOW }).state).toBe('loading');
    expect(collectionHealth({ schedules: [], runs: undefined, now: NOW }).state).toBe('loading');
  });

  it('counts only full collections: the completed checkpoint counts, newer sample or targeted runs do not', () => {
    const checkpoint = { complete: true, phase: 'complete', remaining: 0, capturedAt: iso(8), completedAt: iso(8) };
    expect(lastFullCollection([], checkpoint)).toBe(iso(8));
    expect(lastFullCollection([full(30)], { ...checkpoint, complete: false })).toBe(iso(30));
    const runs = [full(60), { id: 's', actionId: 'scrape.sample', status: 'succeeded', createdAt: iso(2), completedAt: iso(1) }, { id: 't', actionId: 'scrape.targeted', status: 'succeeded', createdAt: iso(2), completedAt: iso(1) }];
    expect(health([on('scrape.full', 24)], runs).problems.map(p => p.id)).toEqual(['stale']);
    expect(ageText(0.2)).toBe('12 minutes');
  });
});

describe('recovering one missed posting', () => {
  it('accepts the public detail address or its process number, nothing else', () => {
    expect(parsePosting('  ')).toBeNull();
    expect(parsePosting('https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/123456')).toEqual({ processId: '123456', recordId: 'opportunity:123456', url: detailUrl('123456') });
    expect(parsePosting('https://bcbid.gov.bc.ca/page.aspx/en/rfp/process_manage_extranet/77/?tab=1')).toMatchObject({ processId: '77', url: 'https://bcbid.gov.bc.ca/page.aspx/en/bpm/process_manage_extranet/77' });
    expect(parsePosting('42')).toMatchObject({ recordId: 'opportunity:42' });
    expect(parsePosting('https://example.org/process_manage_extranet/42')).toHaveProperty('error');
    expect(parsePosting('RFSQ-1')).toHaveProperty('error');
    expect(searchInput('  Example 001  ')).toEqual({ keyword: 'Example 001', maxPages: 1, details: true });
  });

  it('reads back by the exact process number and checks which page a capture read', () => {
    const reply = { record: { kind: 'opportunity', title: 'Example roster', data: { processId: '42', opportunityId: 'EX-1', issuedBy: 'Example Agency', attachments: [{ url: 'https://example.invalid/a', name: 'A' }, { url: 'https://example.invalid/b', name: 'B' }], observedAt: iso(1) } },
      documents: [{ url: 'https://example.invalid/a', status: 'downloaded', bytes: 10 }] };
    const after = savedPosting(reply, '42');
    expect(after).toMatchObject({ saved: true, opportunityId: 'EX-1', buyer: 'Example Agency', links: 2, savedFiles: 1 });
    expect(savedPosting(reply, '43').saved).toBe(false);
    expect(savedPosting({ record: null }, '42').saved).toBe(false);
    const missing = savedPosting(null, '42');
    expect(recoveryResult('capture', '42', { status: 'running' }, undefined, after)).toBeNull();
    expect(recoveryResult('capture', '42', { status: 'succeeded', output: { sourceUrl: detailUrl('41') } }, after, after)).toMatchObject({ ok: false, text: expect.stringContaining('was not process 42') });
    expect(recoveryResult('search', '42', { status: 'succeeded' }, missing, missing)).toMatchObject({ ok: false, text: expect.stringContaining('still not saved') });
    expect(recoveryResult('search', '42', { status: 'failed', error: 'BC Bid did not confirm the filter' }, missing, missing)).toMatchObject({ ok: false });
    expect(recoveryResult('search', '42', { status: 'succeeded' }, after, missing)).toMatchObject({ ok: true, text: 'Read back: process 42 (EX-1) is saved with 2 attachment links. Download its files from the notice.' });
    expect(recoveryResult('capture', '42', { status: 'succeeded', output: { sourceUrl: detailUrl('42') } }, after, after)!.text).toMatch(/nothing on the page had changed/);
  });

  it('keeps notice and user identifiers out of the new source', () => {
    for (const file of ['collection-health.ts', 'missed-posting.ts', 'CollectionHealth.tsx'])
      expect(readFileSync(`zoer/dashboard/procurement/${file}`, 'utf8')).not.toMatch(/\b2\d{5}\b|WorkSafe|065-2026|@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

describe('the demo fixture', () => {
  it('is chosen only by its address and reshapes the demo host replies into the warning', () => {
    expect(scenarioFromHash('#/plugins/bc-bid-monitor/home?demo=collection-stopped')).toBe('collection-stopped');
    expect(scenarioFromHash('#/plugins/bc-bid-monitor/home')).toBeNull();
    expect(applyScenario(null, 'schedules.read', { schedules: [] })).toEqual({ schedules: [] });
    const { schedules } = applyScenario('collection-stopped', 'schedules.read', { schedules: [] }, NOW);
    const { runs } = applyScenario('collection-stopped', 'state', { runs: [full(26), { id: 'x', actionId: 'procurement.collect', createdAt: iso(3), completedAt: iso(3), status: 'succeeded' }] }, NOW);
    expect(runs[1].createdAt).toBe(iso(3));
    const result = collectionHealth({ schedules, runs, checkpointRead: true, now: NOW });
    expect(result.ageHours).toBeCloseTo(26 + STALE_DAYS * 24, 5);
    expect(result.problems.map(p => p.id)).toEqual(['full-review', 'stale', 'details-review']);
  });
});

describe('where it shows', () => {
  afterEach(() => { cleanup(); shared.schedules = undefined; shared.model = undefined; });
  const view = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

  it('Home shows nothing when current and the full warning with review and recovery links when stopped', () => {
    shared.schedules = [on('scrape.full', 6, { nextRunAt: new Date(Date.now() + H).toISOString() })];
    shared.model = { captureRuns: [{ ...full(0), completedAt: new Date(Date.now() - 2 * H).toISOString(), createdAt: new Date(Date.now() - 3 * H).toISOString() }] };
    const { container, unmount } = view(<CollectionHealthBanner place="home" />);
    expect(container.textContent).toBe('');
    unmount();
    shared.schedules = [review('scrape.full', 6), review('scrape.details', 24)];
    shared.model = { captureRuns: [{ ...full(0), completedAt: new Date(Date.now() - 400 * H).toISOString(), createdAt: new Date(Date.now() - 401 * H).toISOString() }] };
    view(<CollectionHealthBanner place="home" />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('BC Bid collection is stale: last full collection 16 days ago');
    expect(screen.getByRole('list', { name: 'Schedules to review' }).children).toHaveLength(2);
    expect(screen.getByText('Review schedules in Operations › Overview').getAttribute('href')).toMatch(/\/status$/);
    expect(screen.getByText('Recover a known missed posting').getAttribute('href')).toMatch(/\/scraper\?recover=1$/);
    expect(screen.getByText(/Saved-file counts:/).parentElement!.textContent).toMatch(/not counted as missing/);
  });

  it('Operations shows a current state as one line, and notices say "all saved" may miss amendments only while stale', () => {
    shared.schedules = [on('scrape.full', 6, { nextRunAt: new Date(Date.now() + H).toISOString() })];
    shared.model = { captureRuns: [{ ...full(0), completedAt: new Date(Date.now() - 2 * H).toISOString(), createdAt: new Date(Date.now() - 3 * H).toISOString() }] };
    const ops = view(<><CollectionHealthBanner place="operations" /><StaleFilesNote processUrl={detailUrl('42')} /></>);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('BC Bid collection is current');
    expect(screen.queryByText(/Files may be incomplete/)).toBeNull();
    ops.unmount();
    shared.schedules = [review('scrape.full', 6)];
    shared.model = { captureRuns: [{ ...full(0), completedAt: new Date(Date.now() - 100 * H).toISOString(), createdAt: new Date(Date.now() - 101 * H).toISOString() }] };
    view(<StaleFilesNote processUrl={detailUrl('42')} />);
    expect(screen.getByRole('note').textContent).toMatch(/Files may be incomplete\..*Retrying downloads only fetches the links already saved/);
    expect(screen.getByText('Check the current BC Bid page ↗').getAttribute('href')).toBe(detailUrl('42'));
  });
});
