/**
 * The browser half of the demo host: the `{ request, subscribe }` object Zoer hands a native workspace
 * (frontend PluginDashboard `nativeHost`). Navigation, appearance, overlays and file bytes are answered here, the way
 * Zoer's page answers them; every other method goes to the demo server's mock host (mock-host.ts).
 */
import type { NativeHost } from '../dashboard/bridge';
import { applyScenario, scenarioFromHash } from './scenarios';

const PLUGIN_HASH = '#/plugins/bc-bid-monitor';
const DEMO_PREFIX = 'Demo:';
const refuse = (what: string) => Promise.reject(new Error(`${DEMO_PREFIX} ${what} is not available in this demo. The data you see is fictional.`));

/** Plugin location from `#/plugins/bc-bid-monitor/<path>?<query>`, as Zoer's `pluginLocation` reads it. */
export function locationFromHash(hash: string) {
  if (!hash.startsWith(PLUGIN_HASH)) return '/';
  const rest = hash.slice(PLUGIN_HASH.length);
  return rest.startsWith('/') ? rest : rest.startsWith('?') ? '/' + rest : '/';
}
const baseUrl = () => window.location.origin + window.location.pathname;
const navigationState = () => ({ version: 1, location: locationFromHash(window.location.hash), baseUrl: baseUrl() });

async function bytes(path: string) {
  const response = await fetch(path);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || 'Downloaded file is unavailable.');
  }
  return response;
}
const documentPath = (input: any) => `/__demo/document?id=${encodeURIComponent(String(input?.id ?? ''))}${input?.sha256 ? `&sha256=${encodeURIComponent(String(input.sha256))}` : ''}`;

export function createDemoHost(options: { isDark(): boolean }): NativeHost & { publish(event: string, result: unknown): void } {
  const listeners = new Set<(event: string, result: any) => void>();
  // An optional fictional scenario (scenarios.ts), fixed for this page load.
  const scenario = scenarioFromHash(window.location.hash);
  const publish = (event: string, result: unknown) => { for (const listener of listeners) listener(event, result); };
  // Back/forward and typed URLs reach the plugin as navigation events, like Zoer's hash router.
  window.addEventListener('hashchange', () => publish('navigation', navigationState()));
  window.addEventListener('popstate', () => publish('navigation', navigationState()));

  async function request(method: string, input?: any): Promise<any> {
    switch (method) {
      case 'navigation.read': return navigationState();
      case 'navigation.write': {
        const target = input?.location;
        if (typeof target !== 'string' || !target.startsWith('/') || target.startsWith('//') || target.length > 8192 || /[\\#]/.test(target)) throw new Error('Invalid plugin location.');
        const hash = PLUGIN_HASH + (target === '/' ? '' : target);
        // pushState/replaceState do not fire hashchange, so the plugin is not told about its own navigation.
        if (input?.mode === 'replace') history.replaceState(null, '', hash); else history.pushState(null, '', hash);
        return navigationState();
      }
      case 'appearance': return { dark: options.isDark(), tokens: {} };
      case 'overlay': return { open: input?.open === true, insets: { top: 0, right: 0, bottom: 0, left: 0 } };
      case 'catalog.download': {
        const blob = await (await bytes(documentPath(input))).blob();
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = String(input?.name || 'document').replace(/[/\\]/g, '_'); link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        return { downloaded: true };
      }
      case 'catalog.preview': {
        if (input?.rendition === 'pdf') return refuse('Converting Office files to PDF');
        const data = new Uint8Array(await (await bytes(documentPath(input))).arrayBuffer());
        if (String.fromCharCode(...data.subarray(0, 5)) !== '%PDF-') throw new Error('Only PDF files can be previewed.');
        const url = URL.createObjectURL(new Blob([data], { type: 'application/pdf' }));
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
        return { url, mediaType: 'application/pdf' };
      }
      case 'catalog.files.read': {
        const response = await bytes(`/__demo/file?id=${encodeURIComponent(String(input?.id ?? ''))}`);
        const name = decodeURIComponent(response.headers.get('X-Zoer-File-Name') ?? '') || 'file';
        return new File([await response.arrayBuffer()], name, { type: response.headers.get('X-Zoer-File-Media-Type') || 'application/octet-stream' });
      }
      case 'catalog.files.put': return refuse('Uploading files');
      case 'catalog.open': return refuse('The Zoer database browser');
      case 'host.navigate': case 'host.showBrowser': return refuse('Opening Zoer pages');
      case 'credentials.open': case 'credentials.delegate': return refuse('Saved sign-ins');
      case 'api.request': return refuse('The Zoer API');
      case 'archive.create': return refuse('Creating zip bundles');
      default: {
        const response = await fetch('/__demo/host', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, input: input ?? null }) });
        const body = await response.json().catch(() => ({ error: `Demo server error (${response.status}).` }));
        if (body.error) throw new Error(body.error);
        return applyScenario(scenario, method, body.result);
      }
    }
  }
  return {
    request,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    publish,
  };
}
