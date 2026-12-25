import { runInput } from '../document-run';
import { isCliModel, cliComputerId } from './model';

/**
 * Every AI batch the plugin starts, under one vocabulary. The host stores them as three batch kinds: `review` (a saved
 * prompt over notices), `procurement-triage` and `procurement-extract` (the pipeline stages).
 */
export const AI_RUN_TITLES: Record<string, string> = { review: 'Prompt review', 'procurement-triage': 'Triage from notice', 'procurement-extract': 'Requirement extraction' };
const VERB: Record<string, string> = { review: 'reviewed', 'procurement-triage': 'triaged', 'procurement-extract': 'extracted' };

export const isAiRun = (batch: { kind?: string } | null | undefined) => !!batch?.kind && batch.kind in AI_RUN_TITLES;
export const isPipelineRun = (batch: { kind?: string } | null | undefined) => batch?.kind === 'procurement-triage' || batch?.kind === 'procurement-extract';
export const aiRunVerb = (kind: string) => VERB[kind] ?? 'done';
/** "Requirement extraction", "Triage from notice · test", "Prompt review · Fit check". */
export function aiRunTitle(batch: { kind?: string; input?: string | null }, prompts: { id: string; name: string }[] = []): string {
  const input = runInput(batch) as any, title = AI_RUN_TITLES[batch.kind ?? ''] ?? 'AI run';
  const prompt = batch.kind === 'review' ? input.prompt?.name ?? prompts.find(item => item.id === input.promptId)?.name : '';
  return [title, prompt, input.dryRun ? 'test' : ''].filter(Boolean).join(' · ');
}
/** Continue a pipeline run: the host skips the notices it already finished. Test runs are repeated from the workbench instead. */
export function pipelineRetry(batch: { id: string; kind: string; input?: string | null }, fallbackModel = '') {
  const saved = runInput(batch) as any, modelProfileId = saved.modelProfileId || fallbackModel, cli = isCliModel(modelProfileId);
  return { actionId: cli ? 'procurement.pipeline.cli' : 'procurement.pipeline', modelProfileId,
    input: { recordIds: saved.recordIds, stage: saved.stage ?? batch.kind.replace('procurement-', ''), resumeRunId: batch.id, ...(cli ? { computerId: cliComputerId(modelProfileId) } : {}) } };
}
