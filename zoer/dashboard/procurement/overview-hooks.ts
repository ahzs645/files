import { useQuery, useQueryClient } from '@tanstack/react-query';
import { host } from '../bridge';
import { useCapabilities } from '../capabilities';
import { documentQueueOptions } from '../document-queue';
import { EXTRACTION_FAILED_COUNT_SQL, PENDING_COUNT_SQL } from '../document-processing';
import { isActiveRun } from '../format';
import { sourceName, sql } from './display';
import { useWorkspace } from '../backend';
import { findSchedule } from './schedule-state';
import { useScheduleBrowsers, useSchedules } from './ScheduleControl';
import { useCollectionRuns, usePresets, useRecentRuns, useWorkflowRuns } from './CollectionRuns';
import { DOCUMENT_GAP_KEY, paged, readDocumentGap, STATUS_SOURCES } from './status-data';
import { SOURCE_SUMMARY_KEYS, sourceSummary, type SourceSummaryInput } from './source-summary';
import { useAwardSources } from './AwardSourcesCard';
import { setupChecklist, type ExtractionCounts } from './status-checklist';
import { FAILED_FILES_SQL, FAILED_TASKS_SQL, failedFiles, failureSummary, type FailureTask } from './source-health';
import { needsYou } from './overview-data';

/**
 * Shared reads for Operations › Overview and Home's one-line summary (kept apart from Status.tsx so Home can count what
 * needs the person without importing the page). Status.tsx re-exports the older hooks for other pages.
 */

/** The document gap of open BC Bid opportunities (one cached read; heavy, so refreshed every two minutes). */
export function useDocumentGap(enabled = true) {
  const schedules = useSchedules(), { data: browsers } = useScheduleBrowsers(enabled);
  const client = useQueryClient();
  const downloads = findSchedule(schedules.data, 'documents.download.missing');
  const browserId = (downloads?.enabled ? downloads.browser?.id ?? downloads.body?.resources?.browserSessionId : undefined)
    ?? (browsers?.downloadsUseCollection ? browsers.collection?.id : browsers?.downloads?.id ?? browsers?.collection?.id)
    ?? '';
  return useQuery({ queryKey: [...DOCUMENT_GAP_KEY, browserId], enabled: enabled && !schedules.isPending,
    queryFn: () => readDocumentGap(Date.now(), browserId, async () => {
      const queue = await client.fetchQuery(documentQueueOptions('open'));
      return typeof queue?.files === 'number' ? queue : null;
    }), staleTime: 60_000, refetchInterval: 120_000 });
}

/** catalog.workspace values behind "last successful collection" and each source's collection state. */
export function useCollectionEntries(enabled = true) {
  return useQuery({ enabled, queryKey: ['catalog', 'procurement-status', 'collections'], queryFn: () => host('catalog.workspace', { keys: SOURCE_SUMMARY_KEYS }), refetchInterval: 30_000 });
}

/** Every source's one summary (source-summary.ts), read once for "Sources at a glance" and the "Needs you" list above it. */
export function useSourceSummaries(enabled = true) {
  const { model } = useWorkspace(), recent = useRecentRuns(enabled), collectionRuns = useCollectionRuns(enabled), entries = useCollectionEntries(enabled), schedules = useSchedules(), presets = usePresets();
  const input: SourceSummaryInput = { entries: entries.data?.entries ?? (entries.data ? [] : undefined), entriesError: !!entries.error, runs: recent.data,
    collectionRuns: collectionRuns.data, captureRuns: model?.captureRuns, schedules: schedules.data, schedulesError: !!schedules.error, presets: presets.data, presetsError: !!presets.error };
  return { ready: !!input.entries, error: !!entries.error, rows: STATUS_SOURCES.map(id => ({ id, name: sourceName(id), ...sourceSummary(id, input) })) };
}

/** Actions whose runs use the BC Bid download browser (portal downloads use their own browser). */
const BC_DOWNLOAD_ACTIONS = ['documents.download', 'documents.download.all', 'documents.download.missing', 'documents.download.queue'];

/** Text extraction counts (document-processing.ts, the same statements Operations › Documents reads). */
export function useExtractionCounts(enabled = true) {
  return useQuery({ queryKey: ['catalog', 'procurement-overview', 'extraction'], enabled, refetchInterval: 60_000, queryFn: async (): Promise<ExtractionCounts> => {
    const [[failed], [pending]] = await Promise.all([sql(EXTRACTION_FAILED_COUNT_SQL), sql(PENDING_COUNT_SQL)]);
    return { failedFiles: Number(failed?.files ?? 0), failedNotices: Number(failed?.notices ?? 0), pendingFiles: Number(pending?.files ?? 0), pendingNotices: Number(pending?.notices ?? 0) };
  } });
}
/** The failure queue (same key and read as Sources, so one cached read): files not saved after an attempt, and failed review steps. */
export function useFailures(enabled = true) {
  return useQuery({ queryKey: ['catalog', 'procurement-source-failures'], enabled, refetchInterval: 60_000,
    queryFn: async () => [...failedFiles(await paged(FAILED_FILES_SQL, [])), ...await paged(FAILED_TASKS_SQL, []) as FailureTask[]] });
}

/**
 * Everything "Needs you" is built from. `checklist` is the step list;
 * `overview` is the Needs you / All clear split and its verdict, the count Home's line shows.
 */
export function useOverviewStatus() {
  const { collection } = useCapabilities();
  const schedules = useSchedules(), browsers = useScheduleBrowsers(), gap = useDocumentGap(collection);
  const runs = useWorkflowRuns(collection), extraction = useExtractionCounts(collection), failures = useFailures(collection);
  const sources = useSourceSummaries(collection), awards = useAwardSources(undefined, collection);
  const active = (runs.data ?? []).filter(run => isActiveRun(run.status));
  const checklist = setupChecklist({ browsers: browsers.data, rows: schedules.data, gap: gap.data,
    downloadActive: active.some(run => BC_DOWNLOAD_ACTIONS.includes(run.actionId ?? '')), extractionRunning: active.some(run => (run.actionId ?? '').startsWith('documents.extract')),
    extraction: extraction.data, failures: failures.data ? failureSummary(failures.data) : undefined,
    sources: collection && sources.ready ? [...sources.rows, { name: 'Contract awards', ...awards }].map(row => ({ name: row.name, status: row.status.text, last: row.last.text, problem: row.problem })) : undefined,
    // A failed or unfinished count is "not known yet", never a silently missing step (and never "Nothing needs you").
    ...(collection ? { extractionUnknown: extraction.error ? 'Could not be read' : 'Loading…', failuresUnknown: failures.error ? 'Could not be read' : 'Loading…', sourcesUnknown: sources.error ? 'Could not be read' : 'Loading…' } : {}) });
  return { schedules, browsers, gap, runs, extraction, failures, sources, awards, checklist, overview: needsYou(checklist.steps) };
}
