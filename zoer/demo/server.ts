/**
 * Backend-free local demo of the Procurement workspace: `bun run zoer:demo` (see zoer/README.md, "Local demo").
 *
 * One Bun process serves the page with Vite (the plugin's own build configuration, `dashboard-config.ts`) and answers
 * the workspace bridge from a temporary catalog seeded with fictional data (catalog.ts, mock-host.ts). No Zoer
 * backend, Convex, browser automation, AI model or network service is used. The catalog is deleted on exit.
 */
import { createServer, type Plugin } from 'vite';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import postcss, { type Root } from 'postcss';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { dashboardConfig, root, zoerRoot } from '../dashboard-config';
import { createDemo } from './catalog';
import { DEMO_PREFIX } from './mock-host';

const port = Number(process.env.ZOER_DEMO_PORT || 5190);
const host = process.env.ZOER_DEMO_HOST || '127.0.0.1';
const entry = resolve(root, 'zoer/demo/main.tsx');
const frontend = resolve(zoerRoot, 'frontend/src');
const page = (profileVersionId: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Procurement demo (fictional data)</title><meta name="zoer-demo-profile" content="${profileVersionId}"></head><body class="antialiased"><div id="root"></div><script type="module" src="/@fs${entry}"></script></body></html>`;

/**
 * The scoping build-native.ts applies to the packaged stylesheet, applied per file in development: plugin rules
 * live under `@scope (.bcbid-native)` and the plugin's colour names map to Zoer's theme tokens, so plugin CSS cannot
 * restyle the host page (the demo banner, dialogs) and the host theme decides the colours. Copied from
 * zoer/build-native.ts; keep the two in step.
 */
const TOKENS: Record<string, string> = { 'bg-base': 'surface-base', 'bg-surface': 'surface-primary', 'bg-surface-strong': 'surface-secondary', 'bg-subtle': 'surface-hover', 'bg-hover': 'surface-hover', 'border-default': 'border-default', 'border-strong': 'input-border', 'border-subtle': 'border-muted', 'text-primary': 'text-primary', 'text-secondary': 'text-secondary', 'text-tertiary': 'text-muted', 'accent': 'accent', 'accent-strong': 'accent-hover', 'accent-muted': 'accent-subtle', 'green': 'status-success', 'red': 'status-error', 'orange': 'status-warning', 'yellow': 'status-warning' };
const THEME = Object.entries(TOKENS).map(([target, source]) => `--color-${target}:var(--${source});`).join('');
const pluginCss = (file: string | undefined) => !!file && !file.includes('/node_modules/') && (file.startsWith(resolve(root, 'zoer/dashboard') + '/') || file.startsWith(resolve(root, 'apps/dashboard') + '/'));
const scopePluginCss = {
  postcssPlugin: 'zoer-demo-native-scope',
  OnceExit(tree: Root) {
    if (!pluginCss(tree.source?.input.file)) return;
    const globals: string[] = [];
    tree.walkAtRules('property', rule => { globals.push(rule.toString()); rule.remove(); });
    tree.walkRules(rule => { rule.selector = rule.selector.replace(/:root|:host|(?<![\w.#=:-])(?:html|body)(?![\w-])/g, ':scope'); });
    const scoped = postcss.parse(`${globals.join('\n')}\n@scope (.bcbid-native) {\n${tree.toString()}\n:scope{${THEME}background:none;min-width:0;color:var(--text-primary)}\n}\n`);
    tree.removeAll(); tree.append(scoped.nodes);
  },
};

/** host.css names the host checkout through a placeholder; fill it in before Tailwind compiles the file. */
const hostCss: Plugin = { name: 'zoer-demo-host-css', enforce: 'pre', transform(code, id) { return id.split('?')[0] === resolve(root, 'zoer/demo/host.css') ? code.replaceAll('__ZOER_FRONTEND__', frontend) : undefined; } };

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
function json(res: ServerResponse, status: number, value: unknown) {
  res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
}

console.log('Seeding the fictional demo catalog…');
const demo = await createDemo();
const stop = () => { demo.close(); process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop); process.on('exit', () => demo.close());

const bridge: Plugin = {
  name: 'zoer-demo-bridge',
  configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://demo.local');
      try {
        if (req.method === 'POST' && url.pathname === '/__demo/host') {
          const { method, input } = JSON.parse(await body(req) || '{}');
          if (typeof method !== 'string') return json(res, 400, { error: 'Method required.' });
          try { return json(res, 200, { result: await demo.host.request(method, input ?? undefined) ?? null }); }
          catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (!message.startsWith(DEMO_PREFIX)) console.warn(`[demo] ${method} failed: ${message}`);
            else if (demo.host.unknown.has(method)) console.warn(`[demo] unknown method ${method}`);
            return json(res, 200, { error: message });
          }
        }
        if (req.method === 'GET' && url.pathname === '/__demo/document') {
          const row = demo.host.store.db.query("SELECT name,media_type,sha256,content FROM documents WHERE id=? AND status='downloaded'").get(url.searchParams.get('id') ?? '') as any;
          const sha256 = url.searchParams.get('sha256');
          if (!row?.content || (sha256 && sha256 !== row.sha256)) return json(res, 404, { error: 'Downloaded file is unavailable.' });
          const bytes = demo.host.store.documentContent(row.content);
          res.setHeader('Content-Type', 'application/octet-stream'); res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(row.name)}"`);
          return res.end(bytes);
        }
        if (req.method === 'GET' && url.pathname === '/__demo/file') {
          const { file, bytes } = demo.host.store.readFile(url.searchParams.get('id') ?? '', 50 * 1024 * 1024);
          res.setHeader('Content-Type', 'application/octet-stream');
          res.setHeader('X-Zoer-File-Name', encodeURIComponent(file.name)); res.setHeader('X-Zoer-File-Media-Type', file.mediaType);
          return res.end(bytes);
        }
        if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
          res.setHeader('Content-Type', 'text/html'); res.setHeader('Cache-Control', 'no-store');
          return res.end(await server.transformIndexHtml('/', page(demo.counts.profileVersionId)));
        }
      } catch (error) { return json(res, 500, { error: error instanceof Error ? error.message : String(error) }); }
      next();
    });
  },
};

const base = dashboardConfig();
// Zoer's own dev plugin for its optional local WordPress sample: some host modules import its virtual ids, and it
// answers them with stubs unless ZOER_WORDPRESS_DEMO_PACKAGE is set.
const { localWordPressDemo } = await import(resolve(zoerRoot, 'frontend/scripts/local-wordpress-demo.ts'));
// Zoer gives native workspaces its plugin-ui modules from frontend/src/plugins/bc-bid (packaged-native.ts `shared`),
// not the sandbox entry points the iframe build uses; resolve them the same way here.
const nativeUi: Record<string, string> = {
  '@zoer/plugin-ui/controls': resolve(frontend, 'plugins/bc-bid/controls.tsx'),
  '@zoer/plugin-ui/analysis': resolve(frontend, 'plugins/bc-bid/analysis.ts'),
};
const aliases = (base.resolve?.alias as { find: string; replacement: string }[]).map(item => nativeUi[item.find] ? { ...item, replacement: nativeUi[item.find]! } : item);
const server = await createServer({
  ...base,
  appType: 'custom',
  plugins: [hostCss, ...(base.plugins ?? []), localWordPressDemo(), bridge],
  resolve: { ...base.resolve, alias: [{ find: /^@zoer-host\//, replacement: frontend + '/' }, ...aliases] },
  define: { ...base.define, 'import.meta.env.VITE_ZOER_NATIVE': 'true' },
  css: { postcss: { plugins: [scopePluginCss] } },
  server: { host, port, strictPort: true, fs: { allow: [root, zoerRoot] } },
  optimizeDeps: { entries: [entry] },
  // Its own pre-bundle cache, so the demo never shares one with `zoer:dev` or a checkout's node_modules.
  cacheDir: resolve(tmpdir(), 'zoer-procurement-demo-vite'),
  logLevel: process.env.ZOER_DEMO_QUIET ? 'warn' : 'info',
});
await server.listen();
console.log(`\nProcurement demo (fictional data, ${demo.counts.notices} notices, ${demo.counts.awards} awards):\n  http://${host}:${port}/#/plugins/bc-bid-monitor/home\nStop with Ctrl+C; the temporary catalog is deleted on exit.`);
