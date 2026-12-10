/**
 * The Zoer host code the demo reuses, loaded from the sibling host checkout (`../zoer`, or `ZOER_UI_ROOT`), the same
 * checkout the plugin build already needs. Using the real catalog, SQL reader, procurement migrations and write
 * operations keeps every response shape identical to Zoer's; nothing here starts a server, a worker or a network call.
 */
import { resolve } from 'node:path';
import { zoerRoot } from '../dashboard-config';

const backend = (path: string) => import(resolve(zoerRoot, 'backend/src', path));

export async function loadHostModules() {
  const [catalog, write, workspace, pipeline] = await Promise.all([
    backend('plugins/plugin-catalog.ts'),
    backend('procurement/write-actions.ts'),
    backend('procurement/workspace-action.ts'),
    backend('procurement/pipeline.ts'),
  ]);
  return {
    /** backend/src/plugins/plugin-catalog.ts: the plugin catalog (records, documents, workspace state, SQL reads). */
    PluginCatalog: catalog.PluginCatalog as new (pluginId: string, root: string) => any,
    /** backend/src/procurement/write-actions.ts: `procurement.write` (reviews, profiles, decisions, tasks, fields). */
    procurementWrite: write.procurementWrite as (store: any, value: unknown, actor?: string) => any,
    /** backend/src/procurement/workspace-action.ts: `procurement.workspace` (migrations + handshake). */
    procurementWorkspace: workspace.procurementWorkspace as (store: any) => any,
    /** backend/src/procurement/pipeline.ts: `procurement.pipeline`, run only while seeding, with the demo model. */
    runProcurementPipeline: pipeline.runProcurementPipeline as (ctx: any, deps: any) => Promise<any>,
  };
}
export type HostModules = Awaited<ReturnType<typeof loadHostModules>>;
