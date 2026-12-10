/**
 * The demo's stand-in for Zoer's workspace bridge (frontend PluginDashboard + backend routes). It answers the
 * methods the Procurement UI sends with the same shapes Zoer returns, from a temporary catalog seeded with fictional
 * data. Reads and the quick, local writes (stars, hide, pursuits, saved searches, decisions, reviews, profiles,
 * tasks, prompts, tags) run the real catalog / procurement code against that catalog. Anything that needs a
 * browser, a model, the network or Zoer's scheduler is refused with a message that says so.
 */
import { randomUUID } from 'node:crypto';
import { updateProcurementState } from '../src/procurement-state';
import type { HostModules } from './host-modules';

export const PLUGIN_ID = 'bc-bid-monitor';
/** Prefix of every refusal, so a person can tell a demo limit from a real error. */
export const DEMO_PREFIX = 'Demo:';
export const demoRefusal = (what: string) => `${DEMO_PREFIX} ${what} is not available in this demo. It needs a running Zoer server (browsers, AI models, network access or the scheduler). The data you see is fictional.`;

export interface DemoRun {
  id: string; actionId: string; status: string; createdAt: string; completedAt: string | null;
  cancelRequestedAt: string | null; error: string | null; queueReason: string | null; paused: boolean;
  statusReason: string | null; output: unknown; input: unknown; presetId?: string;
  resumable?: unknown;
}

const ACTION_TITLES: Record<string, string> = {
  'scrape.full': 'Full BC Bid collection', 'scrape.details': 'BC Bid detail collection', 'scrape.targeted': 'Targeted collection', 'scrape.sample': 'Browser test',
  'scrape.historical': 'Historical collection', 'awards.history': 'Award history collection', 'awards.collect': 'Award collection', 'awards.import': 'Award import',
  'procurement.collect': 'Source collection', 'procurement.collect.browser': 'Browser source collection', 'procurement.publisher.refresh': 'Buyer site refresh', 'procurement.publisher.sweep': 'Buyer site sweep',
  'documents.download': 'Downloading documents', 'documents.download.all': 'Downloading documents', 'documents.download.queue': 'Downloading documents', 'documents.download.portals': 'Downloading portal documents', 'documents.download.missing': 'Downloading missing documents',
  'documents.extract': 'Text extraction', 'documents.extract.pending': 'Text extraction',
  'records.review': 'AI review', 'records.review.cli': 'AI review', 'records.evidence': 'AI evidence', 'records.evidence.cli': 'AI evidence',
  'procurement.pipeline': 'AI pipeline', 'procurement.pipeline.cli': 'AI pipeline', 'procurement.alerts': 'Alert settings', 'procurement.classifications': 'Classification mapping',
  'procurement.enrich': 'Place tagging', 'catalog.normalize': 'Catalog clean-up', 'catalog.migrate': 'Database setup', 'opportunities.import': 'Opportunity import', 'contractAwards.importBatch': 'Award import',
  'opportunities.importBatch': 'Opportunity import', 'browser.open': 'Opening a browser', 'listing.capture': 'Listing capture', 'detail.capture': 'Detail capture',
};

export class DemoHost {
  readonly runs: DemoRun[] = [];
  /** Every method the UI sent that the demo does not know, for the console and the smoke test. */
  readonly unknown = new Set<string>();
  constructor(readonly store: any, readonly modules: HostModules) {}

  addRun(run: Partial<DemoRun> & { actionId: string }): DemoRun {
    const at = new Date().toISOString();
    const row: DemoRun = { id: randomUUID(), status: 'succeeded', createdAt: at, completedAt: at, cancelRequestedAt: null, error: null, queueReason: null, paused: false, statusReason: null, output: null, input: {}, ...run };
    this.runs.unshift(row);
    return row;
  }
  /** Zoer's `projectRun` (backend routes/plugin-workspace.ts): summaries omit the output. */
  private project(run: DemoRun, summary: boolean) {
    const { input: _input, presetId: _preset, resumable, ...rest } = run;
    return { ...rest, output: summary ? null : run.output, ...(resumable ? { resumable } : {}) };
  }
  private recent(run: DemoRun) {
    return { runId: run.id, actionId: run.actionId, ...(run.presetId ? { presetId: run.presetId } : {}), status: run.status, createdAt: run.createdAt, ...(run.completedAt ? { finishedAt: run.completedAt } : {}), input: run.input, ...(run.error ? { error: run.error } : {}), ...(run.resumable ? { resumable: run.resumable } : {}) };
  }

  /** The catalog calls plugin worker code makes (`catalogCall` in zoer/src/worker.ts). */
  catalogCall = async (method: string, input: any) => {
    if (method === 'catalog.read') return this.store.workspaceRead(input ?? {});
    if (method === 'catalog.workspace') return this.store.workspaceState(input ?? {});
    if (method === 'catalog.commit') return this.store.commit(input);
    if (method === 'catalog.query') return this.store.query(input?.statement, input?.parameters ?? []);
    if (method === 'catalog.list') return this.store.list(input ?? {});
    throw new Error(`${DEMO_PREFIX} ${method} is not available to demo actions.`);
  };

  /** Runs an action synchronously and records it like a finished Zoer run. Refused actions never create a run. */
  async runAction(actionId: string, input: any = {}) {
    const runId = randomUUID();
    let output: unknown;
    if (actionId === 'procurement.state') output = await updateProcurementState(this.catalogCall, input, runId);
    else if (actionId === 'procurement.write') output = this.modules.procurementWrite(this.store, input, 'demo-user');
    else if (actionId === 'procurement.workspace') output = this.modules.procurementWorkspace(this.store);
    else if (actionId === 'stars.set') output = this.setStar(input);
    else throw new Error(demoRefusal(ACTION_TITLES[actionId] ? `${ACTION_TITLES[actionId]} (${actionId})` : `The action ${actionId}`));
    return this.addRun({ id: runId, actionId, input, output });
  }

  /** `stars.set`: Zoer applies the saved star to the catalog record's `starred` flag. */
  private setStar(input: any) {
    const { entity, key, starred } = input ?? {};
    if (!['opportunity', 'award'].includes(entity) || typeof key !== 'string' || !key || typeof starred !== 'boolean') throw new Error('Invalid star preference.');
    const record = this.store.record(`${entity}:${key}`) ?? (this.store.workspaceRead({ match: { kind: entity, field: entity === 'award' ? 'importKey' : 'sourceKey', value: key }, limit: 1 }).records[0]);
    if (!record) throw new Error('The catalog record no longer exists.');
    const { revision } = this.store.workspaceRead({ ids: [] });
    this.store.commit({ revision, records: [{ id: record.id, kind: record.kind, title: record.title, data: { ...record.data, starred } }] });
    return { entity, key, starred };
  }

  async request(method: string, input: any = undefined): Promise<unknown> {
    const s = this.store;
    switch (method) {
      case 'host.capabilities': return { version: 1, surface: 'zoer', collection: true, writes: true, ai: true, sourceLabel: 'Fictional demo data' };
      case 'state': {
        const summary = input?.summary === true;
        return { runs: this.runs.slice(0, 100).map(run => this.project(run, summary)), runsTruncated: this.runs.length > 100, artifacts: [] };
      }
      case 'run': {
        const run = this.runs.find(item => item.id === input?.id);
        if (!run) throw new Error('Workspace run not found');
        return { run: this.project(run, false) };
      }
      case 'runs.recent': {
        const limit = Math.min(50, Math.max(1, Number(input?.limit) || 20));
        return { runs: this.runs.filter(run => (!input?.actionId || run.actionId === input.actionId) && (!input?.presetId || run.presetId === input.presetId)).slice(0, limit).map(run => this.recent(run)) };
      }
      case 'cancel': case 'run.pause': case 'run.resume': throw new Error(demoRefusal('Stopping, pausing or resuming runs'));
      case 'schedules.read': return { schedules: [] };
      case 'schedules.save': throw new Error(demoRefusal('Scheduling'));
      case 'presets.list': return { presets: [] };
      case 'presets.save': case 'presets.delete': throw new Error(demoRefusal('Saving collection presets'));
      case 'models': return { models: [], activeModelProfileId: null };
      case 'review.models': return { computers: [], models: [], activeModelProfileId: null, cliStatus: null, catalog: null, cliError: '' };
      case 'host.aiProfiles': return { profiles: [], activeProfileId: null };
      case 'host.providers': return { instances: [] };
      case 'host.computers': return { computers: [] };
      case 'host.browsers': return { browsers: [] };
      case 'connections.list': return { connections: [] };
      case 'assets.list': return { assets: [] };
      case 'action': {
        if (typeof input?.actionId !== 'string') throw new Error('This action requires the host action console.');
        return { run: this.project(await this.runAction(input.actionId, input.input ?? {}), false) };
      }
      case 'action.request': throw new Error(demoRefusal(ACTION_TITLES[input?.actionId] ?? 'Requesting an action'));
      // Catalog (backend routes/plugin-catalog.ts).
      case 'catalog.query': return s.query(input?.statement, input?.parameters ?? []);
      case 'catalog.read': return s.workspaceRead(input ?? {});
      case 'catalog.workspace': return s.workspaceState(input ?? {});
      case 'catalog.history': return s.historyRead(input ?? {});
      case 'catalog.record': return s.details(String(input?.id ?? ''));
      case 'catalog.state': return s.overview();
      case 'catalog.list': return s.list(input ?? {});
      case 'catalog.commit': return s.commit(input);
      case 'catalog.prompts': return s.savePrompt(input ?? {});
      case 'catalog.tags': return s.saveTags(input?.id, input?.tags);
      case 'catalog.files.list': return s.listFiles(input ?? {});
      case 'catalog.files.delete': return s.deleteFile(input?.id);
      case 'catalog.renditions': return { pdf: { supported: false, configured: false, reason: 'Office previews are not available in the demo.', extensions: [], maxBytes: 0 } };
      case 'catalog.documentQueue': return { scope: String(input?.scope ?? ''), asOf: Date.now(), total: 0, pending: 0, failed: 0, records: [], reasons: [] };
      case 'catalog.documentQueueFiles': return { files: [], total: 0 };
      case 'catalog.sync': case 'catalog.skipDownload': case 'catalog.manualDownload': case 'catalog.manualUndo':
        throw new Error(demoRefusal('Changing downloads'));
      default:
        this.unknown.add(method);
        throw new Error(`${DEMO_PREFIX} the method ${method} is not part of the demo host.`);
    }
  }
}
