import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// The host's own parsers: what Zoer runs on install (manifest) and after every resumable slice (step envelope).
import { parseResumableStepOutput } from '../../zoer/backend/src/integration-runner-protocol';
import { validateResumableAction } from '../../zoer/sdk/packages/plugin-contracts/src/manifest-extensions/resumable';
import { LISTING_URL } from '../zoer/src/scrape';
import { browserCheck, idOf, memoryCatalog, plainSite, rateLimited, runFull, type Site } from './fixtures/full-scrape-harness';

const manifest = JSON.parse(readFileSync(new URL('../zoer/manifest.json', import.meta.url), 'utf8'));
const action = manifest.integration.actions.find((item: any) => item.id === 'scrape.full');

describe('scrape.full under the Zoer host contract', () => {
  it('declares a valid resumable block whose lock input is a required string', () => {
    expect(validateResumableAction(action)).toBeNull();
    expect(action.inputSchema.required).toContain(action.resumable.lock.input);
  });

  it('every envelope of a mixed run (rate limit, browser check, timeouts, a parked notice) parses as a host step envelope', async () => {
    let captures = 0, limited = 0, checks = 0;
    const site: Site = (url, page, at) => {
      if (url !== LISTING_URL) {
        captures++;
        if (idOf(url) === '300004' && limited++ < 2) throw rateLimited(1234);
        if (idOf(url) === '300006' && checks++ === 0) return browserCheck();
        if (idOf(url) === '300008' && captures < 30) throw new Error('Native browser goto failed (400). [timeout; TimeoutError]');
        if (idOf(url) === '300009') return { ...plainSite(1, 1)(url, page, at), html: '<html></html>' };
      }
      return plainSite(3, 5)(url, page, at);
    };
    const run = await runFull(memoryCatalog(), site, { onNeedsUser: () => true });
    const kinds = new Set<string>();
    for (const step of run.steps) {
      expect(parseResumableStepOutput(step.envelope)).toMatchObject({ ok: true });
      kinds.add(step.envelope.resumable);
    }
    // `retry` comes from the tail, where only failing notices remain and a slice saves nothing.
    expect([...kinds].sort()).toEqual(['continue', 'done', 'needs-user', 'retry']);
    // 300009 never loads; 300008 times out on all three attempts. Both are parked.
    expect(run.output).toMatchObject({ listingCount: 15, detailCount: 13, failed: 2 });
  });
});
