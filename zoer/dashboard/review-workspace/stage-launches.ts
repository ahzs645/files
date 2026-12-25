import { useSyncExternalStore } from 'react';
import { host } from '../bridge';
import { queryClient } from '../query-client';
import { REVIEW_KEY } from './actions';
import { noticeKey } from './notice-queries';

// Pipeline runs started here keep being followed after the notice closes; their results land in the review queries.
export type Launch = { runId: string; stage: string; status: string; error?: string };
export const TERMINAL = ['succeeded', 'failed', 'cancelled', 'outcome_unknown'];
const launches = new Map<string, Launch[]>(), launchListeners = new Set<() => void>(), NONE: Launch[] = [];
const setLaunch = (recordId: string, launch: Launch) => { launches.set(recordId, [launch, ...(launches.get(recordId) ?? []).filter(item => item.runId !== launch.runId)].slice(0, 5)); launchListeners.forEach(listener => listener()); };
export const useLaunches = (recordId: string) => useSyncExternalStore(listener => { launchListeners.add(listener); return () => { launchListeners.delete(listener); }; }, () => launches.get(recordId) ?? NONE);
async function follow(recordId: string, launch: Launch) {
  for (const deadline = Date.now() + 6 * 3_600_000; Date.now() < deadline;) {
    await new Promise(resolve => setTimeout(resolve, 2500));
    let run: any;
    try { run = (await host('state', { summary: true })).runs?.find((item: any) => item.id === launch.runId); } catch { continue; }
    if (!run) continue;
    if (run.status !== launch.status) { launch = { ...launch, status: run.status, error: run.error }; setLaunch(recordId, launch); void queryClient.invalidateQueries({ queryKey: noticeKey(recordId, 'runs') }); }
    if (TERMINAL.includes(run.status)) { void queryClient.invalidateQueries({ queryKey: REVIEW_KEY }); return; }
  }
}

/** Show a run started for this notice as queued and keep following it. */
export function followLaunch(recordId: string, runId: string, stage: string) {
  const launch = { runId, stage, status: 'queued' };
  setLaunch(recordId, launch);
  void follow(recordId, launch);
  void queryClient.invalidateQueries({ queryKey: noticeKey(recordId, 'runs') });
}
