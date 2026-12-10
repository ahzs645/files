/**
 * Creates the demo's temporary catalog: a fresh directory under the system temp folder, Zoer's own PluginCatalog
 * on it, and the fictional seed. The directory is removed when the demo stops; nothing persists between runs.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostModules } from './host-modules';
import { DemoHost, PLUGIN_ID } from './mock-host';
import { seedDemo } from './seed';

export async function createDemo(now = Date.now()) {
  const root = mkdtempSync(join(tmpdir(), 'zoer-procurement-demo-'));
  try {
    const modules = await loadHostModules();
    const store = new modules.PluginCatalog(PLUGIN_ID, root);
    const host = new DemoHost(store, modules);
    const counts = await seedDemo(host, now);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try { store.db.close(); } catch { /* Already closed. */ }
      rmSync(root, { recursive: true, force: true });
    };
    return { host, root, counts, close };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
