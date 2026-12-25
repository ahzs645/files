import type { RememberedModel } from '../review-workspace/review-model-memory';

/** What the model picker reports: a hosted model profile, or a computer's installed CLI (`codex:<computerId>`). */
export type ModelChoice = { modelProfileId: string; computerId?: string; cliSelection?: any };

/** The one place that tells an installed CLI from a hosted model. */
export const isCliModel = (modelProfileId: string | null | undefined) => /^(codex|opencode|claude):/.test(modelProfileId ?? '');
export const cliComputerId = (modelProfileId: string) => modelProfileId.slice(modelProfileId.indexOf(':') + 1);

/**
 * How to run `action` with a choice: CLI models use the action's `.cli` twin and name the computer (and the CLI's own
 * model and effort, when chosen); hosted models use the action as it is. Every AI launch in the plugin goes through here.
 */
export function modelRun(action: string, choice: ModelChoice): { actionId: string; input: { computerId?: string; cliSelection?: unknown }; modelProfileId: string } {
  if (!isCliModel(choice.modelProfileId)) return { actionId: action, input: {}, modelProfileId: choice.modelProfileId };
  return { actionId: `${action}.cli`, modelProfileId: choice.modelProfileId,
    input: { computerId: choice.computerId || cliComputerId(choice.modelProfileId), ...(choice.cliSelection ? { cliSelection: choice.cliSelection } : {}) } };
}

const CLI_NAMES: Record<string, string> = { codex: 'Codex', opencode: 'OpenCode', claude: 'Claude' };
/** "Codex CLI · gpt-5 · high", or the hosted model's name. */
export function modelText(choice: ModelChoice | RememberedModel | null | undefined, models: { id: string; name?: string }[] = []): string {
  if (!choice?.modelProfileId) return '';
  if (!isCliModel(choice.modelProfileId)) return models.find(model => model.id === choice.modelProfileId)?.name || choice.modelProfileId;
  const provider = choice.modelProfileId.slice(0, choice.modelProfileId.indexOf(':'));
  return [`${CLI_NAMES[provider]} CLI`, choice.cliSelection?.cliModel, choice.cliSelection?.cliEffort].filter(Boolean).join(' · ');
}

/** The model a one-click question starts on when nothing was used before: Zoer's active model, else the first ready one. */
export function defaultModel(response: { models?: any[]; activeModelProfileId?: string | null } | undefined): ModelChoice | null {
  const ready = (response?.models ?? []).filter(model => model.authReady);
  const model = ready.find(item => item.id === response?.activeModelProfileId) ?? ready[0];
  return model ? { modelProfileId: model.id } : null;
}
