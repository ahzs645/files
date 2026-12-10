/**
 * Demo page: mounts the plugin's real native workspace (zoer/dashboard/native-entry.tsx) the way Zoer's
 * PluginDashboard does (scope class context, dialog provider, `host` prop), with Zoer's own stylesheet and controls,
 * against the demo host. Only a short banner is added, so nobody mistakes the fictional data for real tenders.
 */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import NativeWorkspace from '../dashboard/native-entry';
import { DialogProvider } from '@zoer/plugin-ui/controls';
import { NativeScopeContext } from '@zoer-host/plugins/native-scope';
import { createDemoHost } from './browser-host';
import './host.css';
import './demo.css';

const THEME_KEY = 'zoer-procurement-demo-theme';
const readTheme = () => { try { return localStorage.getItem(THEME_KEY); } catch { return null; } };
let dark = (readTheme() ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';
document.documentElement.classList.toggle('dark', dark);
const host = createDemoHost({ isDark: () => dark });
// Assess as the seeded company profile, as a returning user would. The choice is a per-reader localStorage preference
// (review-workspace/profile-context.ts); each demo run gets a new catalog, so an older stored id would read as none.
const demoProfile = document.querySelector<HTMLMetaElement>('meta[name="zoer-demo-profile"]')?.content;
if (demoProfile) try { localStorage.setItem('procurement-review-profile-version', demoProfile); } catch { /* Private window: pick it in "Assess as". */ }
if (!location.hash.startsWith('#/plugins/bc-bid-monitor')) history.replaceState(null, '', '#/plugins/bc-bid-monitor/home');

function Demo() {
  const [isDark, setDark] = useState(dark);
  const toggle = () => {
    dark = !isDark; setDark(dark);
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light'); } catch { /* Private window: theme resets on reload. */ }
    host.publish('appearance', { dark, tokens: {} });
  };
  return <div className="demo-page">
    <div className="demo-banner" role="note">
      <strong>Demo</strong>
      <span>Fictional data in a temporary local database. No Zoer server, AI model or network is used; collection, downloads and AI runs are turned off. Changes reset when the demo restarts.</span>
      <button type="button" onClick={toggle}>{isDark ? 'Light theme' : 'Dark theme'}</button>
    </div>
    <main className="demo-workspace">
      <DialogProvider>
        <NativeScopeContext.Provider value="bcbid-native">
          <NativeWorkspace host={host} />
        </NativeScopeContext.Provider>
      </DialogProvider>
    </main>
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Demo /></StrictMode>);
