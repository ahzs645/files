import { useContext, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { BidPreferences } from '../../apps/dashboard/src/components/preferences/BidPreferences';
import { parseContractAwardsJson, normalizeContractAwardImportRecord } from '../../packages/shared/src/contractAwards';
import { annotateBuyerRecord } from './market/buyers';
import { useCapabilities } from './capabilities';
import { readAll, useAction } from './backend';
import { host } from './bridge';
import { downloadCsvWithManifest, downloadRecords, EXPORT_CONTENTS, exportManifest, manifestNote } from './export';
import { sourceName } from './procurement/display';
import { ALL_SOURCE_COLUMNS, PURSUIT_COLUMNS, allSourcesManifest, readAllSources, readPursuitRows, readSourceCounts, type SourceCount } from './settings-export';
import { readProcurementState } from './procurement/state-client';
import { PluginLink } from './procurement/links';
import './scraper.css';
import './settings-export.css';

type Entity = 'award' | 'opportunity';
const NOUN: Record<Entity, [string, string]> = { opportunity: ['opportunity', 'opportunities'], award: ['award', 'awards'] };
/**
 * Saved rows per source for one kind, shared by the BC Bid buttons and the all-sources line (`readSourceCounts` reads
 * them in rowid ranges that each fit the host's time limit). Not polled: they are a guide, and an import refreshes them.
 */
function useSourceCounts(entity: Entity) {
  return useQuery({ queryKey: ['catalog', 'export-count-sources', entity], staleTime: 300_000, retry: 1,
    queryFn: () => readSourceCounts(entity, async (statement, parameters = []) => (await host('catalog.query', { statement, parameters })).rows) });
}
function parseAwardImport(text: string) {
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) && parsed[0]?.opportunityDescription !== undefined
    ? parsed.map((row: any) => ({ ...normalizeContractAwardImportRecord(row), ...(typeof row.starred === 'boolean' ? { starred: row.starred } : {}), ...(typeof row.sourceUrl === 'string' ? { sourceUrl: row.sourceUrl } : {}) }))
    : parseContractAwardsJson(text);
}

/** Export (CSV or JSON) and JSON import for one record type. */
function ExportImport({ entity }: { entity: Entity }) {
  const { onlyStarred } = useContext(BidPreferences);
  const { collection } = useCapabilities();
  const counts = useSourceCounts(entity), bcBid = counts.data?.find(row => row.sourceId === 'bc-bid') ?? (counts.data ? { total: 0, shortlisted: 0 } : undefined);
  const [exporting, setExporting] = useState(false), [exportError, setExportError] = useState('');
  const [importing, setImporting] = useState(false), [importError, setImportError] = useState(''), [imported, setImported] = useState('');
  const importOpportunities = useAction('opportunities.importBatch'), importAwards = useAction('contractAwards.importBatch');
  const [one, many] = NOUN[entity];
  const rows = bcBid ? (onlyStarred ? bcBid.shortlisted : bcBid.total) : undefined;
  const exportRows = async (format: 'csv' | 'json') => {
    setExporting(true); setExportError('');
    try { downloadRecords((await readAll(entity, !!onlyStarred, true)).map(row => annotateBuyerRecord(row, entity)), entity, format); }
    catch (error) { setExportError((error as Error).message); } finally { setExporting(false); }
  };
  const importFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0]; if (!file) return;
    setImporting(true); setImportError(''); setImported('');
    try {
      let saved = 0;
      if (entity === 'award') { const records = parseAwardImport(await file.text()); if (!records.length) throw new Error('No awards found in this file.'); for (let i = 0; i < records.length; i += 100) await importAwards({ records: records.slice(i, i + 100), fileName: file.name }); saved = records.length; }
      else { const records = JSON.parse(await file.text()); if (!Array.isArray(records) || !records.length) throw new Error('Use a JSON array of opportunities.'); for (let i = 0; i < records.length; i += 50) await importOpportunities({ records: records.slice(i, i + 50), fileName: file.name }); saved = records.length; }
      setImported(`Imported ${saved.toLocaleString()} ${saved === 1 ? one : many} from ${file.name}.`); void counts.refetch();
    } catch (error) { setImportError((error as Error).message); } finally { setImporting(false); input.value = ''; }
  };
  const label = entity === 'award' ? 'Awards' : 'Opportunities';
  return <section className="zoer-history" aria-labelledby={`settings-${entity}`}>
    <h2 id={`settings-${entity}`}>{label}</h2>
    <p>{counts.isPending ? 'Counting…' : !bcBid ? `Couldn’t count saved ${many} just now; the downloads still work.` : `${rows!.toLocaleString()} ${onlyStarred ? 'shortlisted ' : ''}BC Bid ${one} row${rows === 1 ? '' : 's'}${onlyStarred ? ` of ${bcBid.total.toLocaleString()} saved` : ' saved'} (every saved row, repeat listings included, so this can exceed the count elsewhere).`} {EXPORT_CONTENTS[entity]}</p>
    <div className="zoer-record-tools">
      <Btn variant="secondary" disabled={rows === 0 || exporting} onClick={() => void exportRows('csv')}>Download CSV</Btn>
      <Btn variant="secondary" disabled={rows === 0 || exporting} onClick={() => void exportRows('json')}>Download JSON</Btn>
      {exporting && <span role="status">Exporting…</span>}
    </div>
    {exportError && <p role="alert">{exportError}</p>}
    <AllSources entity={entity} counts={counts.data} failed={!!counts.error} />
    {collection && <details><summary data-zoer-disclosure="">Import {one} JSON</summary>
      <p>{entity === 'award' ? 'A JSON file of awards exported here or from the BC Bid award search. Awards already saved are updated, not duplicated.' : 'A JSON array of opportunities exported here. Opportunities already saved are updated, not duplicated.'}</p>
      <input type="file" accept=".json,application/json" aria-label={`Import ${one} JSON`} disabled={importing} onChange={event => void importFile(event.currentTarget)} />
      {importing && <p role="status">Saving {many}…</p>}{imported && <p role="status">{imported}</p>}{importError && <p role="alert">{importError}</p>}</details>}
  </section>;
}

/**
 * Every source's rows of one kind as one CSV with a manifest (Import takes BC Bid JSON only). Shown only when another
 * source has rows, so a BC Bid-only catalog keeps one set of buttons.
 */
function AllSources({ entity, counts, failed }: { entity: Entity; counts?: SourceCount[]; failed: boolean }) {
  const { onlyStarred } = useContext(BidPreferences);
  const [busy, setBusy] = useState(false), [note, setNote] = useState(''), [error, setError] = useState('');
  const sources = (counts ?? []).filter(row => (onlyStarred ? row.shortlisted : row.total) > 0);
  // Without counts the button stays: the export reads in pages and does not depend on them.
  if (!failed && !sources.some(row => row.sourceId !== 'bc-bid')) return null;
  const total = counts ? sources.reduce((sum, row) => sum + (onlyStarred ? row.shortlisted : row.total), 0) : null, [one] = NOUN[entity];
  const download = async () => {
    setBusy(true); setNote(''); setError('');
    try {
      const rows = await readAllSources(entity, !!onlyStarred), manifest = allSourcesManifest(entity, rows.length, total, !!onlyStarred);
      downloadCsvWithManifest([...ALL_SOURCE_COLUMNS], rows.map(row => ALL_SOURCE_COLUMNS.map(key => row[key])), manifest);
      setNote(manifestNote(manifest));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="bid-settings-sources">
    <p>All sources: {total === null ? `every saved ${onlyStarred ? 'shortlisted ' : ''}${one} row` : <>{total.toLocaleString()} {onlyStarred ? 'shortlisted ' : ''}{one} rows ({sources.map(row => `${sourceName(row.sourceId)} ${(onlyStarred ? row.shortlisted : row.total).toLocaleString()}`).join(', ')})</>}. One row each with source, reference, title, buyer, status, type, {entity === 'award' ? 'award' : 'closing'} date, link and shortlisted. For reading and analysis; it cannot be imported.</p>
    <div className="zoer-record-tools"><Btn variant="secondary" disabled={busy} onClick={() => void download()}>Download all sources CSV</Btn>{busy && <span role="status">Exporting…</span>}</div>
    {note && <p role="status">{note}</p>}{error && <p role="alert">{error}</p>}
  </div>;
}

/** The pursuit list (stage, notes, last change) as CSV. */
function PursuitsExport() {
  const state = useQuery({ queryKey: ['catalog', 'procurement-state'], queryFn: readProcurementState });
  const [note, setNote] = useState(''), [error, setError] = useState('');
  const count = state.data?.pursuits.length;
  const download = async () => {
    setNote(''); setError('');
    try {
      const rows = await readPursuitRows(), file = `procurement-pursuits-${rows.length}-${new Date().toISOString().slice(0, 10)}.csv`;
      const manifest = exportManifest({ file, scope: 'Every opportunity on the pursuit list', filters: {}, rowsExported: rows.length, totalMatching: rows.length, notes: ['Stages and notes as saved in Pursuits; a removed pursuit is not listed.'] });
      downloadCsvWithManifest([...PURSUIT_COLUMNS], rows, manifest); setNote(manifestNote(manifest));
    } catch (e) { setError((e as Error).message); }
  };
  return <section className="zoer-history" aria-labelledby="settings-pursuits">
    <h2 id="settings-pursuits">Pursuits</h2>
    <p>{state.isPending ? 'Counting…' : state.error ? `Could not read pursuits: ${(state.error as Error).message}` : `${count!.toLocaleString()} ${count === 1 ? 'pursuit' : 'pursuits'}. One row each: opportunity ID, source, title, stage, notes and last change.`}</p>
    <div className="zoer-record-tools"><Btn variant="secondary" disabled={!count} onClick={() => void download()}>Download CSV</Btn></div>
    {note && <p role="status">{note}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}

/** Exports that live beside their data, listed here so this page names every export. */
function OtherExports() {
  return <section className="zoer-history" aria-labelledby="settings-other-exports">
    <h2 id="settings-other-exports">Other exports</h2>
    <ul className="bid-settings-list">
      <li><PluginLink to="/procurement">Opportunities › Browse</PluginLink>: select opportunities (or all matching ones), then Export CSV or Export JSON: one row each with the work fit, assessment, decision and evidence scope for the active profile.</li>
      <li><PluginLink to="/evidence">Opportunities › Evidence</PluginLink>: Export CSV writes the extracted facts (dates, amounts, conditions) with their state, per opportunity.</li>
      <li><PluginLink to="/ai-review?view=analysis">Insights › AI results</PluginLink>: Export CSV writes one prompt's results.</li>
    </ul>
  </section>;
}

/** Setup › Import & export: BC Bid round-trip files, every source as CSV, pursuits, and where the other exports are. */
export function SettingsPage() {
  const { onlyStarred, setOnlyStarred } = useContext(BidPreferences);
  const { collection } = useCapabilities();
  return <div className="bid-settings">
    <header><h1 className="bid-settings-title">Import &amp; export</h1>
      <p className="rw-muted">The JSON and CSV files under each heading hold BC Bid rows in full and can be imported again. Where other sources have rows, an all-sources CSV follows. Pursuits and the other exports are listed below.</p></header>
    {setOnlyStarred && <label className="bid-settings-filter"><input type="checkbox" checked={!!onlyStarred} onChange={event => setOnlyStarred(event.target.checked)} /> Shortlisted only</label>}
    <ExportImport entity="opportunity" />
    <ExportImport entity="award" />
    <PursuitsExport />
    <OtherExports />
    {collection && <p className="rw-muted">CanadaBuys CSV files are imported from <PluginLink to="/sources">Operations › Sources</PluginLink>.</p>}
  </div>;
}
