import { fileSize } from './file-size';
import { useState } from 'react';
import './documents.css';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../apps/dashboard/src/components/ui/Button';
import { host } from './bridge';
import { refreshAfterChange } from './backend';
import { useCapabilities } from './capabilities';
import { count, plural } from './format';
import { PluginLink } from './procurement/Status';
import { paged } from './procurement/status-data';
import { OwnCopyAction } from './procurement/OwnCopyAction';
import { TOO_LARGE_ERROR } from './procurement/notice-files';
import { DOCUMENT_STATS_SQL, FAILED_ROWS_SQL, isWaitingForCheck, unsavedFailures, type FailedRow } from './document-processing';

const query = (statement: string, parameters: (string | number)[] = []) => host('catalog.query', {statement,parameters});
const PAGE = 50;

/** The stat row's counts (one cached read, shared with the Text extraction card). */
export const useDocumentStats = (enabled = true) => useQuery({queryKey:['procurement','document-stats'],enabled,queryFn:()=>query(DOCUMENT_STATS_SQL),refetchInterval:10000});
/** Files not saved after a failed download, one row per file (the failure queue's rule), for the tile and Files. */
export const useFailedFiles = (enabled = true) => useQuery({queryKey:['procurement','failed-files'],enabled,refetchInterval:60_000,
  queryFn:async()=>unsavedFailures(await paged(FAILED_ROWS_SQL,[]) as FailedRow[])});

const isTooLarge = (row: { error?: string | null }) => TOO_LARGE_ERROR.test(row.error ?? '');
/** After an own copy is saved: the failed list, the counts and the workspace. */
function useAfterOwnCopy() {
  const client = useQueryClient();
  return () => { void client.invalidateQueries({ queryKey: ['procurement'] }); void refreshAfterChange(); };
}

/**
 * Operations › Documents: files over Zoer's 150 MiB download limit, each with "Download from BC Bid" and "Add the file
 * you downloaded", so they can be completed from here instead of from each notice. Collection-gated; hidden when none.
 */
export function TooLargeFiles({ onDetails }: { onDetails(recordId: string): void }) {
  const { collection } = useCapabilities();
  const failed = useFailedFiles(collection), refresh = useAfterOwnCopy();
  const [message, setMessage] = useState('');
  const rows = (failed.data ?? []).filter(isTooLarge);
  if (!collection || (!rows.length && !message)) return null;
  return <section className="zoer-history doc-card" aria-label="Files too large for Zoer">
    <div className="doc-card-head"><div>
      <h2>{rows.length ? `${plural(rows.length, 'file')} too large for Zoer to download` : 'Files too large for Zoer to download'}</h2>
      <p className="research-note">Zoer downloads files up to 150 MiB. Download each one from BC Bid yourself, then add it here (up to 1 GiB). It is saved as that notice’s file. <PluginLink to="/manual-downloads?reason=large">Work through them in Manual downloads</PluginLink></p>
    </div></div>
    {message && <p role="status">{message}</p>}
    {rows.length > 0 && <div className="research-file-list doc-file-list">{rows.map(row => {
      const reference = row.recordId.replace(/^(opportunity|award):/, '');
      return <article key={row.id}>
        <div className="research-file-info">
          <strong>{row.name}</strong>
          <span className="research-note">{row.title ?? row.recordId}{reference.includes(':') ? '' : ` · ${reference}`}</span>
          <OwnCopyAction recordId={row.recordId} documentId={row.id} name={String(row.name ?? 'This file')} url={row.url} onSaved={name => setMessage(`${name} is saved from your copy.`)} onDone={refresh} />
        </div>
        <div className="research-toolbar doc-file-actions"><Button variant="ghost" onClick={() => onDetails(row.recordId)}>Open</Button></div>
      </article>;
    })}</div>}
  </section>;
}

type TextPart = { key: 'readable' | 'pending' | 'extractFailed' | 'unreadable'; label: string; hint: string; to?: string; onClick?: () => void };
/**
 * Operations › Documents' summary, three cards: the files saved (with their size), how far text extraction got on them
 * (one bar whose four parts add up to the files saved, each part named and linked below it), and the files a failed
 * download left unsaved. "Download failed" counts files still not saved, not failed rows.
 */
export function DocumentStats({onShowPending}: {refreshKey?: string; onShowPending?: () => void}) {
  const stats=useDocumentStats(), failed=useFailedFiles();
  const row=stats.data?.rows?.[0];
  if(stats.error)return <p role="alert">{(stats.error as Error).message}</p>;
  if(!row)return <p role="status" className="research-note">Counting saved files…</p>;
  const n=(key:string)=>Number(row[key]??0), waiting=failed.data?.filter(item=>isWaitingForCheck({status:'failed',error:item.error})).length??0;
  const parts:TextPart[]=[
    {key:'readable',label:'Readable by AI',hint:'Text extracted'},
    {key:'pending',label:'Text pending',hint:'Not read yet · Text extraction below',onClick:onShowPending},
    {key:'extractFailed',label:'Text failed',hint:'Could not be read · open in Files',to:'/files?fileStatus=extractFailed'},
    {key:'unreadable',label:'No text',hint:'Scans, drawings · open in Files',to:'/files?fileStatus=unreadable'},
  ];
  const saved=n('downloaded'), share=(key:string)=>saved>0?n(key)/saved*100:0;
  const failedCount=failed.data?.length;
  return <div className="doc-summary" aria-label="Saved files">
    <div className="doc-sum-card">
      <span className="doc-sum-label">Files saved</span>
      <PluginLink to="/files" className="doc-sum-value doc-stat-link">{count(saved)}</PluginLink>
      <small className="doc-stat-hint">{fileSize(n('bytes'))} of originals · all opportunities · open Files</small>
    </div>
    <div className="doc-sum-card doc-sum-text">
      <span className="doc-sum-label">Text in the saved files</span>
      <div className="doc-meter" role="img" aria-label={parts.map(part=>`${count(n(part.key))} ${part.label.toLowerCase()}`).join(', ')}>{parts.filter(part=>n(part.key)>0).map(part=><span key={part.key} data-part={part.key} style={{flexGrow:Math.max(share(part.key),0.6)}} />)}</div>
      <div className="doc-legend">{parts.map(part=>{const value=count(n(part.key)); return <div key={part.key} data-part={part.key} data-zero={n(part.key)===0||undefined}>
        <span className="doc-legend-label"><i aria-hidden="true" />{part.label}</span>
        {part.to?<PluginLink to={part.to} className="doc-legend-value doc-stat-link">{value}</PluginLink>
          :part.onClick?<button type="button" className="doc-legend-value doc-stat-link" aria-label={`${value} ${part.label}: go to Text extraction`} onClick={part.onClick}>{value}</button>
          :<span className="doc-legend-value">{value}</span>}
        <small className="doc-stat-hint">{part.hint}</small>
      </div>;})}</div>
    </div>
    <div className="doc-sum-card" data-tone={failedCount?'bad':undefined}>
      <span className="doc-sum-label">Download failed</span>
      <PluginLink to="/files?fileStatus=failed" className="doc-sum-value doc-stat-link">{failed.data?count(failed.data.length):'…'}</PluginLink>
      <small className="doc-stat-hint">{failed.data?waiting?`${count(waiting)} waiting for you · open in Files`:'Still not saved · open in Files':'Counting files…'}</small>
    </div>
  </div>;
}

/** Opportunities › Files lives in FileLibrary.tsx (type filter, group by opportunity); this name stays for older imports. */
export { FileLibrary as DocumentFiles } from './FileLibrary';
