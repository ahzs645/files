import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
// The host's own validator (strict Ajv 2020): what Zoer runs on install, on input and after every finished run.
import { enforceIntegrationSchema, validateIntegrationSchema } from '../../zoer/sdk/packages/plugin-contracts/src/integration-schema';
import { workerActionOutputs } from './fixtures/zoer-action-outputs';
import { METADATA_FILTER_KEYS } from '../zoer/dashboard/procurement/metadata-filter';
import { SAVED_STATUS_SCOPES, validateProcurementFilters } from '../zoer/dashboard/procurement/state-contract';

const manifest = JSON.parse(readFileSync(new URL('../zoer/manifest.json', import.meta.url), 'utf8'));
const action = (id: string) => manifest.integration.actions.find((item: any) => item.id === id);

describe('manifest schemas under the Zoer host validator', async () => {
  const outputs = await workerActionOutputs();
  it('compiles every action input and output schema', () => {
    for (const item of manifest.integration.actions) for (const schema of [item.inputSchema, item.outputSchema]) if (schema) {
      expect(() => validateIntegrationSchema(schema), item.id).not.toThrow();
    }
  });
  it.each(outputs.map(item => [item.actionId, item.label, item.output] as const))('accepts the real %s output (%s)', (actionId, _label, output) => {
    expect(() => enforceIntegrationSchema(action(actionId).outputSchema, output, 'output')).not.toThrow();
  });
  it('accepts the status and metadata fields the saved-search form sends, even on other buyer sites', () => {
    const schema = action('procurement.state').inputSchema;
    const save = (filters: unknown) => enforceIntegrationSchema(schema, {
      operation: 'search.upsert', expectedVersion: 0, id: 'verify-bids', name: 'Check buyer websites', filters,
    }, 'input');
    const filters = {
      ...Object.fromEntries(METADATA_FILTER_KEYS.map(key => [key, ''])),
      source: 'browser-sites', kind: 'opportunity', search: '', region: '', category: '', buyer: '',
      supplier: '', classification: '', deadline: 'all', shortlist: false, place: '', exclude: '', statusScope: 'unknown',
    };
    expect(() => save(filters)).not.toThrow();
    for (const statusScope of SAVED_STATUS_SCOPES) {
      const validated = validateProcurementFilters({ ...filters, statusScope, aiLabel: 'Roads' });
      expect(() => save(validated)).not.toThrow();
    }
    for (const invalid of [{ arbitrary: '' }, { statusScope: 'maybe' }, { aiLabel: 'a'.repeat(201) }, { status: 's'.repeat(301) }]) {
      expect(() => save({ ...filters, ...invalid })).toThrow();
    }
  });
  it('accepts exactly one scrape.details mode', () => {
    const schema = action('scrape.details').inputSchema;
    expect(() => enforceIntegrationSchema(schema, { recordIds: ['opportunity:1'] }, 'input')).not.toThrow();
    expect(() => enforceIntegrationSchema(schema, { missing: { limit: 50 } }, 'input')).not.toThrow();
    for (const input of [{}, { recordIds: ['opportunity:1'], missing: { limit: 5 } }, { missing: { limit: 51 } }, { missing: {} }])
      expect(() => enforceIntegrationSchema(schema, input, 'input')).toThrow();
  });
  it('accepts Keep documents current inputs and its counted output', () => {
    const declared = action('documents.download.missing');
    for (const input of [{}, { limit: 500, scope: 'open' }, { scope: 'current', resumeRunId: 'run-1' }, { scope: 'all' }])
      expect(() => enforceIntegrationSchema(declared.inputSchema, input, 'input')).not.toThrow();
    for (const input of [{ limit: 0 }, { limit: 3001 }, { scope: 'everything' }, { recordIds: [] }])
      expect(() => enforceIntegrationSchema(declared.inputSchema, input, 'input')).toThrow();
    const counts = { selected: 3, completed: 2, failed: 1, skippedNoLinks: 0, needsDetails: 4, waitingForUser: 0, remaining: 7 };
    expect(() => enforceIntegrationSchema(declared.outputSchema, counts, 'output')).not.toThrow();
    expect(() => enforceIntegrationSchema(declared.outputSchema, { ...counts, total: 10, modelCalls: 0 }, 'output')).not.toThrow();
    expect(() => enforceIntegrationSchema(declared.outputSchema, { ...counts, skippedLoginRequired: 2, skippedTooLarge: 1, skippedOutsideAllowlist: 0 }, 'output')).not.toThrow();
    expect(() => enforceIntegrationSchema(declared.outputSchema, { ...counts, extra: 1 }, 'output')).toThrow();
  });
});
