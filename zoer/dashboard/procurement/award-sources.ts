import { AWARD_COLLECT_ACTION, awardCollectionKey } from './source-adapters';
import { sourceErrorText, type CollectionError } from './source-errors';
import { isLive, runState, type RecentRun } from './source-schedules';
import type { Tone } from './source-overview';
import type { TableRow } from './source-cards';
import { SOURCES } from './catalog';
import { count, plural, when } from '../format';

/**
 * Award collection (`awards.collect`) as Operations shows it: one row per source and one summary for all of them, read
 * from each source's saved state (`procurement:awards:<source>:collection`, award-collection.ts) and Zoer's runs of the
 * action. Pure: callers pass what they read. BC Bid's awards are collected in the browser and stay on its own card.
 */
export const AWARD_SOURCES: readonly { id: string; unit: string; scope: string; url?: string }[] = [
  { id: 'canadabuys', unit: 'fiscal year', scope: 'BC-related federal awards, this fiscal year', url: 'https://open.canada.ca/data/en/dataset/a1acb126-9ce8-40a9-b889-5da2b1dd20cb' },
  { id: 'bidsandtenders', unit: 'portal', scope: 'Awarded notices of BC public buyers' },
  { id: 'municipal-sites', unit: 'site', scope: 'Results that RDCK, RDBN and TNRD publish' },
];
export const AWARD_KEYS = AWARD_SOURCES.map(source => awardCollectionKey(source.id));
export const ALL_AWARDS_INPUT = { sourceId: 'all' };

export interface AwardInput {
  /** catalog.workspace values for AWARD_KEYS; undefined while unread. */
  entries: { key: string; value: unknown }[] | undefined;
  entriesError?: boolean;
  /** Recent runs; only `awards.collect` ones are used. */
  runs?: RecentRun[];
  /** Saved awards per source; undefined while unread. */
  saved?: Map<string, number>;
  now?: number;
}
export interface AwardRow extends TableRow { lastAt: string | null }

const sourceName = (id: string) => SOURCES.find(source => source.id === id)?.label ?? id;
const object = (value: unknown): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null;
/** The shared error sentences speak of opportunities; these records are awards. */
const awardText = (text: string) => text.replaceAll('Opportunities', 'Awards').replaceAll('opportunities', 'awards');

/** The live award run covering a source (`all` covers every one). */
export const liveAwardRun = (runs: RecentRun[] | undefined, sourceId?: string) =>
  runs?.find(run => run.actionId === AWARD_COLLECT_ACTION && isLive(run) && (!sourceId || run.input?.sourceId === sourceId || run.input?.sourceId === 'all'));

function stateStatus(state: Record<string, any>, unit: string, now: number): { tone: Tone; text: string; problem: boolean } {
  const units = Object.values(object(state.units) ? state.units : {}).filter(object), code = state.error?.code;
  switch (state.status) {
    case 'complete': return { tone: 'good', text: 'Collected', problem: false };
    case 'running': return Date.parse(state.leaseUntil) < now ? { tone: 'warn', text: 'Interrupted; the next run continues', problem: false } : { tone: 'busy', text: 'Collecting', problem: false };
    case 'paused': return { tone: 'idle', text: code === 'cancelled' ? 'Stopped; the next run continues' : 'Interrupted; the next run continues', problem: false };
    case 'incomplete': {
      if (code === 'time_budget') return { tone: 'warn', text: 'Part-way · the next run continues', problem: false };
      const failed = units.filter(item => item.status === 'failed').length;
      return { tone: 'warn', text: failed ? `Needs attention · ${plural(failed, unit)} failed` : 'Needs attention · partly collected', problem: true };
    }
    case 'failed': return { tone: 'warn', text: 'Needs attention · last collection failed', problem: true };
    default: return { tone: 'warn', text: 'Saved state not readable', problem: true };
  }
}

export function awardRows(input: AwardInput): AwardRow[] {
  const now = input.now ?? Date.now();
  return AWARD_SOURCES.map(source => {
    const base = { id: source.id, label: sourceName(source.id), place: source.scope, url: source.url, saved: input.saved ? input.saved.get(source.id) ?? 0 : null };
    const run = liveAwardRun(input.runs, source.id), live = run ? runState(run) : null;
    const none = (text: string) => ({ ...base, statusText: live?.text ?? text, tone: live?.tone ?? 'idle' as Tone, problem: false, lastAt: null });
    if (!input.entries) return { ...none(input.entriesError ? 'Unknown' : 'Loading…'), lastCollected: input.entriesError ? 'Unknown' : 'Loading…', lastRun: '' };
    const state = input.entries.find(entry => entry.key === awardCollectionKey(source.id))?.value;
    if (state === undefined || state === null) return { ...none('Not collected yet'), lastCollected: 'Never', lastRun: 'Not collected' };
    if (!object(state)) return { ...none('Saved state not readable'), problem: true, tone: 'warn' as Tone, lastCollected: 'Unknown', lastRun: 'Unknown' };
    const units = Object.values(object(state.units) ? state.units : {}).filter(object);
    // The newest success of the source or of any one unit, as the opportunity sources count it.
    const lastAt = [time(state.lastSuccessAt), ...units.map(unit => time(unit.lastSuccessAt))].filter((at): at is string => !!at).sort((a, b) => Date.parse(b) - Date.parse(a))[0] ?? null;
    const status = stateStatus(state, source.unit, now), error = status.problem ? sourceErrorText(state.error as CollectionError | null) : null;
    return { ...base, statusText: live?.text ?? status.text, tone: live?.tone ?? status.tone, problem: status.problem, lastAt,
      ...(error ? { message: awardText(error.text), detail: error.detail } : {}),
      lastCollected: when(lastAt, now, 'Never'), lastRun: units.length ? `${count(units.filter(unit => unit.status === 'complete').length)} of ${plural(units.length, source.unit)} complete` : 'Not recorded' };
  });
}

/** The card's (and Overview's) one status and "last collected" for all award sources. */
export function awardSummary(rows: AwardRow[], input: AwardInput): { status: { tone: Tone; text: string }; last: { text: string; note: string | null }; problem: boolean } {
  const now = input.now ?? Date.now(), run = liveAwardRun(input.runs), live = run ? runState(run) : null;
  const problems = rows.filter(row => row.problem), collected = rows.filter(row => row.lastAt), waiting = rows.find(row => row.tone === 'warn');
  const last = collected.map(row => row.lastAt!).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const status = live ? { tone: live.tone, text: live.text } : !input.entries ? { tone: 'idle' as Tone, text: input.entriesError ? 'Unknown' : 'Loading…' }
    : problems.length ? { tone: 'warn' as Tone, text: `Needs attention · ${problems.length === 1 ? problems[0].label : plural(problems.length, 'source')}` }
      : waiting ? { tone: waiting.tone, text: waiting.statusText } : collected.length ? { tone: 'good' as Tone, text: 'Collected' } : { tone: 'idle' as Tone, text: 'Not collected yet' };
  return { status, problem: !live && !!input.entries && problems.length > 0, last: !input.entries ? { text: input.entriesError ? 'Unknown' : 'Loading…', note: null }
    : { text: when(last, now, 'Never'), note: last && collected.length < rows.length ? `${count(collected.length)} of ${plural(rows.length, 'source')}` : null } };
}
