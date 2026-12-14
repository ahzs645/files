import { findSchedule, intervalText, scheduleKind, scheduleState, stopReason, type ScheduleRow } from './schedule-state';
import { bcCheckpointHealth, type BcBidCollectionRun } from './source-health';
import { isLive } from './source-schedules';
import { plural, when } from '../format';

/**
 * BC Bid collection health: whether new postings and amendments can still reach the catalog. File counts ("3 of 3
 * saved") cover only links a collection already saved, so a stopped or stale full collection hides new postings and
 * amendments without any file showing as missing. Pure: pages pass the schedule rows, run history and the
 * `checkpoint:full` value they already read (no reads or polling of its own).
 */

/** Discovery (`scrape.full`) and its follow-up (`scrape.details`): the two schedules that find new postings and amendments. */
export const DISCOVERY_ACTION = 'scrape.full', DETAILS_ACTION = 'scrape.details';
/** A daily schedule counts as stale after this many hours since the last successful full collection. */
export const STALE_HOURS = 36;
/** Longer schedules get half an interval of grace: weekly reads stale after 252 hours. */
export const staleAfterHours = (intervalHours: number | undefined) =>
  Math.max(STALE_HOURS, Number.isFinite(intervalHours) && intervalHours! > 0 ? Math.ceil(intervalHours! * 1.5) : 0);

export type CollectionHealthState = 'loading' | 'unavailable' | 'running' | 'healthy' | 'no-evidence' | 'attention';
export type CollectionProblemId = 'full-review' | 'full-off' | 'full-failed' | 'full-waiting' | 'stale' | 'details-review' | 'details-off' | 'details-failed' | 'details-waiting';
export interface CollectionProblem { id: CollectionProblemId; actionId: string | null; text: string }
export interface CollectionHealth {
  state: CollectionHealthState; tone: 'good' | 'busy' | 'warn' | 'idle';
  title: string; summary: string;
  problems: CollectionProblem[];
  /** Last successful full collection (completion time) and its age; null when none is recorded. */
  lastFullAt: string | null; ageHours: number | null; staleAfter: number; stale: boolean;
  /** What file counts can and cannot say while discovery is behind. */
  coverage: string;
  /** Schedule rows behind the problems, for per-schedule review links. */
  reviewRows: ScheduleRow[];
}
export interface CollectionHealthInput {
  schedules: ScheduleRow[] | undefined; schedulesError?: boolean;
  /** Recent runs of this plugin (any actions); undefined while unread. */
  runs: readonly BcBidCollectionRun[] | undefined; runsError?: boolean;
  /** The saved `checkpoint:full` value; `checkpointRead` false while the workspace entry is unread. */
  checkpoint?: unknown; checkpointRead?: boolean;
  now?: number;
}

const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
const runFinished = (run: BcBidCollectionRun) => time(run.finishedAt) ?? time(run.completedAt);
const live = (run: BcBidCollectionRun) => isLive({ ...run, runId: run.runId ?? run.id ?? '', input: run.input ?? {}, finishedAt: run.finishedAt ?? undefined });

/** "15 days", "30 hours", "45 minutes": how long ago, for a sentence. */
export function ageText(hours: number): string {
  if (hours < 1) return plural(Math.max(1, Math.round(hours * 60)), 'minute');
  if (hours < 48) return plural(Math.round(hours), 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

/** The newest completion time of a successful full collection: run history or the completed checkpoint, whichever is later. */
export function lastFullCollection(runs: readonly BcBidCollectionRun[] | undefined, checkpoint?: unknown): string | null {
  const times = (runs ?? []).filter(run => run.actionId === DISCOVERY_ACTION && run.status === 'succeeded').map(runFinished).filter((at): at is string => !!at);
  const saved = checkpoint === undefined ? null : bcCheckpointHealth('checkpoint:full', checkpoint);
  if (saved?.completed && time(saved.successfulAt)) times.push(saved.successfulAt);
  return times.sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
}

const NAMES: Record<string, string> = { [DISCOVERY_ACTION]: 'Full collection (finds new postings and amendments)', [DETAILS_ACTION]: 'Missing-details capture' };
const reason = (text: string) => text.replace(/\.$/, '');
/** The explanation's first sentence ("A plugin update changed …, so Zoer turned it off"); the review link says what to do. */
const firstSentence = (text: string) => reason(text.split(/(?<=\.)\s/)[0]).replace(/^./, c => c.toLowerCase());

/** Problems of one schedule: needs review, turned off, last run failed or waiting for a browser check. */
function scheduleProblems(row: ScheduleRow | undefined, actionId: string, latest: BcBidCollectionRun | undefined, now: number): CollectionProblem[] {
  const full = actionId === DISCOVERY_ACTION, name = NAMES[actionId], id = (kind: string) => `${full ? 'full' : 'details'}-${kind}` as CollectionProblemId;
  if (row) {
    const kind = scheduleKind(row, now);
    if (kind === 'stopped') return [{ id: id('review'), actionId, text: `${name} schedule needs review: ${firstSentence(stopReason(row.error ?? ''))}.` }];
    if (kind === 'paused') return [{ id: id('off'), actionId, text: `${name} schedule is turned off (was ${intervalText(row.intervalHours).toLowerCase()}).` }];
    if (kind === 'waiting') return [{ id: id('waiting'), actionId, text: `${name} is waiting for a browser check in the collection browser.` }];
    if (kind === 'retrying' || row.lastStatus === 'failed') return [{ id: id('failed'), actionId, text: `${name}: the last scheduled run failed${row.error ? ` (${reason(row.error)})` : ''}${kind === 'retrying' ? '; Zoer retries it by itself' : ''}.` }];
  }
  // A failed latest run counts whether a schedule or a person started it.
  if (latest && ['failed', 'outcome_unknown'].includes(latest.status)) return [{ id: id('failed'), actionId, text: `${name}: the last run ${latest.status === 'failed' ? 'failed' : 'ended with an unknown outcome'}${latest.error ? ` (${reason(latest.error)})` : ''}.` }];
  return [];
}

export function collectionHealth(input: CollectionHealthInput): CollectionHealth {
  const now = input.now ?? Date.now();
  const fullRow = findSchedule(input.schedules, DISCOVERY_ACTION), detailsRow = findSchedule(input.schedules, DETAILS_ACTION);
  const staleAfter = staleAfterHours(fullRow?.intervalHours);
  const sorted = [...(input.runs ?? [])].sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  const latest = (actionId: string) => sorted.find(run => run.actionId === actionId);
  const running = sorted.find(run => run.actionId === DISCOVERY_ACTION && live(run));
  const lastFullAt = input.runs || input.checkpointRead ? lastFullCollection(input.runs, input.checkpointRead ? input.checkpoint : undefined) : null;
  const ageHours = lastFullAt ? Math.max(0, (now - Date.parse(lastFullAt)) / 3_600_000) : null;
  const stale = ageHours !== null && ageHours > staleAfter;
  const base = { lastFullAt, ageHours, staleAfter, stale };
  const since = lastFullAt ? `${when(lastFullAt, now)} (${ageText(ageHours!)} ago)` : null;
  const coverage = since
    ? `File counts cover only links already saved. Postings and amendments BC Bid published after ${since} are not in the catalog yet, so they are not counted as missing.`
    : 'File counts cover only links already saved. Without a recorded full collection, new postings and amendments may be missing without any file showing as missing.';

  if ((!input.schedules && !input.schedulesError) || (!input.runs && !input.runsError && !input.checkpointRead))
    return { ...base, state: 'loading', tone: 'idle', title: 'Checking BC Bid collection…', summary: '', problems: [], coverage, reviewRows: [] };

  const problems = [
    ...(input.schedules ? scheduleProblems(fullRow, DISCOVERY_ACTION, running ? undefined : latest(DISCOVERY_ACTION), now) : []),
    ...(stale ? [{ id: 'stale' as const, actionId: null, text: `The last successful full collection finished ${since}; a full collection ${fullRow ? intervalText(fullRow.intervalHours).toLowerCase() : 'every day'} counts as stale after ${plural(staleAfter, 'hour')}.` }] : []),
    ...(input.schedules ? scheduleProblems(detailsRow, DETAILS_ACTION, latest(DETAILS_ACTION), now) : []),
  ];
  const reviewRows = [fullRow, detailsRow].filter((row): row is ScheduleRow => !!row && problems.some(problem => problem.actionId === row.actionId && /review|off|failed|waiting/.test(problem.id)));
  const scheduleBlocked = problems.some(problem => problem.id !== 'stale');

  // A running full collection is the fix for staleness; a schedule that needs review still needs the person.
  if (running && !scheduleBlocked)
    return { ...base, state: 'running', tone: 'busy', title: 'BC Bid full collection is running', summary: since ? `Last completed ${since}. New postings and amendments are being collected now.` : 'New postings and amendments are being collected now.', problems, coverage, reviewRows };
  if (problems.length) {
    const title = stale ? `BC Bid collection is stale: last full collection ${ageText(ageHours!)} ago` : 'BC Bid collection needs attention';
    const summary = scheduleBlocked ? 'New postings and amendments are not being collected until the schedules below are reviewed and running again.' : 'New postings and amendments published since then are not in the catalog yet.';
    return { ...base, state: 'attention', tone: 'warn', title, summary, problems, coverage, reviewRows };
  }
  if (input.schedulesError || input.runsError)
    return { ...base, state: 'unavailable', tone: 'idle', title: 'BC Bid collection health unknown', summary: `${input.schedulesError ? 'Schedules' : 'Run history'} could not be read, so stopped or stale collection cannot be ruled out.`, problems, coverage, reviewRows };
  if (!lastFullAt)
    return { ...base, state: 'no-evidence', tone: 'idle', title: 'No successful full BC Bid collection recorded', summary: `Recent run history and the saved checkpoint show no completed full collection${fullRow ? '' : ', and none is scheduled'}. Check Operations › Sources › BC Bid.`, problems, coverage, reviewRows };
  return { ...base, state: 'healthy', tone: 'good', title: 'BC Bid collection is current', summary: `Last full collection ${since}${fullRow ? `; ${scheduleState(fullRow, now).status.toLowerCase()}` : '; not scheduled, runs only when started'}.`, problems, coverage: `Postings and amendments published since ${since} are picked up by the next full collection.`, reviewRows };
}

/** Whether a notice's "all files saved" may be missing newer amendments (BC Bid notices while discovery is stale or stopped). */
export const amendmentsMayBeMissing = (health: Pick<CollectionHealth, 'state' | 'stale' | 'problems'> | undefined) =>
  !!health && (health.stale || health.state === 'no-evidence' || health.problems.some(problem => problem.id.startsWith('full-')));
