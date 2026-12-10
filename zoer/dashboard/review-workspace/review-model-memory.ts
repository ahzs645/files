/**
 * The computer and model the last AI stage in this browser ran with, so the next notice starts on them instead of
 * "Choose a computer…". Per browser (localStorage), not shared: Zoer's selector checks it is still usable before
 * offering it (`initialChoice`), and older hosts ignore it.
 */
export type RememberedModel = { computerId: string; modelProfileId: string; cliSelection?: any };
const KEY = 'procurement:review-model:v1';

export function rememberedReviewModel(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): RememberedModel | null {
  try {
    const value = JSON.parse(storage?.getItem(KEY) ?? 'null');
    return value && typeof value.computerId === 'string' && value.computerId && typeof value.modelProfileId === 'string' && value.modelProfileId ? value : null;
  } catch { return null; }
}

export function rememberReviewModel(model: { computerId?: string; modelProfileId?: string; cliSelection?: unknown }, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  if (!model.computerId || !model.modelProfileId) return;
  try { storage?.setItem(KEY, JSON.stringify({ computerId: model.computerId, modelProfileId: model.modelProfileId, ...(model.cliSelection ? { cliSelection: model.cliSelection } : {}) })); } catch { /* Storage blocked: the picker starts empty, as before. */ }
}
