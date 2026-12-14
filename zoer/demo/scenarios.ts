/**
 * Optional demo scenarios, chosen with `demo=<name>` in the page address (`#/plugins/bc-bid-monitor/home?demo=…`) and
 * kept for that page load. They reshape only the demo host's replies in the browser; the seeded catalog is unchanged.
 *
 * `collection-stopped`: a plugin update left both BC Bid discovery schedules needing review and the last successful
 * full collection 15 days old, so the collection health warning shows. All names are fictional.
 */
export type DemoScenario = 'collection-stopped';
export const SCENARIOS: readonly DemoScenario[] = ['collection-stopped'];

export function scenarioFromHash(hash: string): DemoScenario | null {
  const value = new URLSearchParams(hash.split('?')[1] ?? '').get('demo');
  return SCENARIOS.includes(value as DemoScenario) ? value as DemoScenario : null;
}

const DAY = 86_400_000, CHANGED = 'Scheduled action, permissions or settings changed. Review and save this schedule again.';
const BROWSER = { id: 'demo-browser', name: 'Demo collection browser', provider: 'clearcote', native: true, ready: true };
/** The full collection's runs move back this far (their order is kept). */
export const STALE_DAYS = 15;

export function applyScenario(scenario: DemoScenario | null, method: string, result: any, now = Date.now()): any {
  if (scenario !== 'collection-stopped') return result;
  if (method === 'schedules.read') {
    const off = (actionId: string, intervalHours: number, input: Record<string, unknown> = {}) => ({ actionId, enabled: false, intervalHours, state: 'needs_attention', lastStatus: 'succeeded', error: CHANGED, browser: BROWSER, body: { input } });
    return { ...result, schedules: [
      off('scrape.full', 6, { scope: 'all-current-public-opportunities' }),
      off('scrape.details', 24, { missing: { limit: 50 } }),
      { actionId: 'documents.download.queue', enabled: true, intervalHours: 6, state: 'retrying', lastStatus: 'failed', consecutiveFailures: 4, retryAt: new Date(now + 6 * 3_600_000).toISOString(), error: 'BC Bid downloads could not be started (browser worker recovery is in progress).', browser: BROWSER, body: { input: { scope: 'open' } } },
    ], browsers: { collection: BROWSER, downloads: BROWSER, downloadsUseCollection: true } };
  }
  if ((method === 'state' || method === 'runs.recent') && Array.isArray(result?.runs)) {
    const shift = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value) - STALE_DAYS * DAY).toISOString() : value;
    return { ...result, runs: result.runs.map((run: any) => run.actionId === 'scrape.full' ? { ...run, createdAt: shift(run.createdAt), completedAt: shift(run.completedAt), finishedAt: shift(run.finishedAt) } : run) };
  }
  return result;
}
