// @vitest-environment jsdom
/** One model choice, one run list: how every AI launch is addressed, named and retried. */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { validateCatalogSelect } from '../../zoer/backend/src/catalog-reader';
vi.mock('../zoer/dashboard/procurement/display', () => ({ sql: vi.fn() }));
vi.mock('../zoer/dashboard/bridge', () => ({ host: vi.fn(), hasNativeHost: () => true, subscribeHost: () => () => {} }));
const { defaultModel, isCliModel, modelRun, modelText } = await import('../zoer/dashboard/ai/model');
const { aiRunTitle, isAiRun, pipelineRetry } = await import('../zoer/dashboard/ai/runs');
const { estimateText } = await import('../zoer/dashboard/ai/estimate');
const { REVIEWED_WORK_SQL, carriedSentence, readReviewedWork, rerunText } = await import('../zoer/dashboard/review-workspace/reviewed-work');
const { returnRow } = await import('../zoer/dashboard/procurement/list-place');
const { quietTitle } = await import('../zoer/dashboard/review-workspace/nav');
const { filterRequirements, NO_FILTERS, toConfirm } = await import('../zoer/dashboard/review-workspace/notice-queries');

describe('model choice', () => {
  it('sends a CLI choice to the .cli action with its computer, model and effort; hosted models use the plain action', () => {
    const cliSelection = { cliProvider: 'codex', cliModel: 'gpt-5', cliEffort: 'high' };
    expect(modelRun('records.evidence', { modelProfileId: 'codex:pc-1', computerId: 'pc-1', cliSelection })).toEqual({ actionId: 'records.evidence.cli', modelProfileId: 'codex:pc-1', input: { computerId: 'pc-1', cliSelection } });
    // Older hosts report only the model id, which names the computer.
    expect(modelRun('records.review', { modelProfileId: 'claude:pc-2' }).input).toEqual({ computerId: 'pc-2' });
    expect(modelRun('procurement.pipeline', { modelProfileId: 'hosted', computerId: 'pc-1' })).toEqual({ actionId: 'procurement.pipeline', modelProfileId: 'hosted', input: {} });
    expect(isCliModel('hosted')).toBe(false);
  });
  it('names the choice and falls back to the active ready model', () => {
    expect(modelText({ modelProfileId: 'codex:pc-1', cliSelection: { cliModel: 'gpt-5' } })).toBe('Codex CLI · gpt-5');
    expect(modelText({ modelProfileId: 'm1' }, [{ id: 'm1', name: 'Team model' }])).toBe('Team model');
    const models = [{ id: 'a', authReady: true }, { id: 'b', authReady: true }, { id: 'c', authReady: false }];
    expect(defaultModel({ models, activeModelProfileId: 'b' })).toEqual({ modelProfileId: 'b' });
    expect(defaultModel({ models, activeModelProfileId: 'c' })).toEqual({ modelProfileId: 'a' });
    expect(defaultModel({ models: [] })).toBeNull();
  });
});

describe('AI runs', () => {
  const input = JSON.stringify({ recordIds: ['r1', 'r2'], stage: 'extract', modelProfileId: 'codex:pc-1' });
  it('lists pipeline stages with prompt reviews, by name', () => {
    expect(['review', 'procurement-triage', 'procurement-extract', 'download'].filter(kind => isAiRun({ kind }))).toEqual(['review', 'procurement-triage', 'procurement-extract']);
    expect(aiRunTitle({ kind: 'procurement-extract', input })).toBe('Requirement extraction');
    expect(aiRunTitle({ kind: 'procurement-triage', input: '{"dryRun":true}' })).toBe('Triage from notice · test');
    expect(aiRunTitle({ kind: 'review', input: '{"promptId":"p"}' }, [{ id: 'p', name: 'Fit check' }])).toBe('Prompt review · Fit check');
  });
  it('retries a pipeline run by continuing it on the same computer', () => {
    expect(pipelineRetry({ id: 'run-1', kind: 'procurement-extract', input })).toEqual({ actionId: 'procurement.pipeline.cli', modelProfileId: 'codex:pc-1', input: { recordIds: ['r1', 'r2'], stage: 'extract', resumeRunId: 'run-1', computerId: 'pc-1' } });
    expect(pipelineRetry({ id: 'run-2', kind: 'procurement-triage', input: '{"recordIds":["r1"],"modelProfileId":"hosted"}' })).toEqual({ actionId: 'procurement.pipeline', modelProfileId: 'hosted', input: { recordIds: ['r1'], stage: 'triage', resumeRunId: 'run-2' } });
  });
  it('says how much a prompt review reads', () => {
    expect(estimateText(3, 2, 60_000, true)).toBe('Reads 3 notices and 2 files (about 20 pages of text). Unchanged notices reuse their last result unless you re-run them.');
    expect(estimateText(1, 0, 0, true)).toContain('none has a file with readable text');
    expect(estimateText(1, 0, 0, false)).toContain('Reads 1 notice without files.');
    expect(estimateText(0, 0, 0, true)).toBe('');
  });
});

describe('a new extraction and earlier reviews', () => {
  it('counts reviews and matches on the current extraction only, in a query the host accepts', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE procurement_stage_runs(id,record_id,stage,is_current);CREATE TABLE procurement_requirements(id,stage_run_id);CREATE TABLE procurement_facts(id,stage_run_id);
      CREATE TABLE procurement_review_state(target_type,target_id);CREATE TABLE procurement_matches(requirement_id);
      INSERT INTO procurement_stage_runs VALUES('old','r1','extract',0),('new','r1','extract',1),('t','r1','triage',1),('n2','r2','extract',1);
      INSERT INTO procurement_requirements VALUES('q0','old'),('q1','new'),('q2','new'),('q3','n2');INSERT INTO procurement_facts VALUES('f1','new');
      INSERT INTO procurement_review_state VALUES('requirement','q0'),('requirement','q1'),('fact','f1');INSERT INTO procurement_matches VALUES('q0'),('q1'),('q2');`);
    validateCatalogSelect(REVIEWED_WORK_SQL(150), Array(150).fill('r'));
    const read = (async (statement: string, parameters: any[]) => db.prepare(statement).all(...parameters)) as any;
    expect(await readReviewedWork(['r1', 'r2'], read)).toEqual({ notices: 1, reviews: 2, matches: 2 });
  });
  it('promises to keep them only when this Zoer does, and says nothing when there are none', () => {
    const work = { notices: 1, reviews: 2, matches: 1 };
    expect(rerunText(work, true)).toEqual({ warn: false, text: 'A new extraction keeps your 2 reviews and 1 company match. Anything the AI now words differently comes back for you to confirm.' });
    expect(rerunText(work, false)).toMatchObject({ warn: true, text: expect.stringContaining('Update Zoer first') });
    expect(rerunText(work, undefined)?.warn).toBe(false);
    expect(rerunText({ notices: 0, reviews: 0, matches: 0 }, true)).toBeNull();
    expect(carriedSentence('4 requirements. Earlier reviews: 3 kept, 1 to confirm.')).toBe('Earlier reviews: 3 kept, 1 to confirm.');
    expect(carriedSentence('4 requirements.')).toBe('');
  });
  it('lists carried work that still needs a person', () => {
    const row = (reviewState: string | null, confirmed?: boolean) => ({ reviewState, grounding: 'exact', text: 'x', ordinal: 1, match: confirmed === undefined ? null : { status: 'supported', confirmed } }) as any;
    const rows = [row('needs_clarification'), row('accepted', false), row('accepted', true), row(null)];
    expect(rows.map(toConfirm)).toEqual([true, true, false, false]);
    expect(filterRequirements(rows, { ...NO_FILTERS, review: 'confirm' })).toHaveLength(2);
  });
});

describe('finding your place', () => {
  it('returns to the open notice, or its neighbour once it has left the list', () => {
    expect(returnRow('b', ['a', 'b', 'c'], ['a', 'b', 'c'])).toBe('b');
    expect(returnRow('b', ['a', 'b', 'c'], ['a', 'c'])).toBe('c');
    expect(returnRow('c', ['a', 'b', 'c'], ['a', 'b'])).toBe('b');
    expect(returnRow('x', ['a'], ['a'])).toBeNull();
  });
  it('names pages that show no title of their own', () => {
    expect(quietTitle('/procurement?search=x')).toBe('Browse opportunities');
    expect(quietTitle('/procurement?view=matrix')).toBe('Fit matrix');
    expect(quietTitle('/runs?kind=reviews')).toBe('Runs');
    expect(quietTitle('/ai-review?view=analysis')).toBe('AI results');
    expect(quietTitle('/insights')).toBe('');
  });
});
