import { useState } from 'react';
import { host } from '../bridge';
import { count, plural } from '../format';

const text = (value: unknown) => typeof value === 'string' ? value : (value as any)?.name ? [(value as any).name, (value as any).reason].filter(Boolean).join(': ') : JSON.stringify(value);

/** What an evidence answer read: per notice, the files found, saved and read, what was left out, and each cited file version. */
export function AiSources({ result }: { result: any }) {
  const [error, setError] = useState(''), [downloading, setDownloading] = useState('');
  const records: any[] = Array.isArray(result?.coverage?.records) ? result.coverage.records : [];
  const versions = [...new Map((Array.isArray(result?.evidence) ? result.evidence : []).map((item: any) => item.version).filter((version: any) => version?.documentId && version.sha256).map((version: any) => [version.sha256, version])).values()] as any[];
  if (!records.length && !versions.length) return null;
  const download = async (version: any) => {
    setError(''); setDownloading(version.sha256);
    try { await host('catalog.download', { id: version.documentId, sha256: version.sha256, name: version.name }); }
    catch (e) { setError((e as Error).message); } finally { setDownloading(''); }
  };
  return <details className="pc-ai-sources"><summary data-zoer-disclosure="">What this answer read</summary>
    {records.map((record, index) => <div key={record.recordId || index}>
      <p><strong>{record.title || record.recordId}</strong> · {record.discovered == null ? 'files found unknown' : `${plural(record.discovered, 'file')} found`}, {count(record.downloaded ?? 0)} saved, {count(record.readable ?? 0)} readable</p>
      {record.recordTruncated && <p role="alert">The notice was too long, so only its first part was read.</p>}
      {([['Not saved', record.missing], ['No readable text', record.unreadable], ['Left out of this answer', record.omitted]] as const).map(([name, values]) => Array.isArray(values) && values.length > 0 && <div key={name}><span>{name}</span><ul>{values.map((value, i) => <li key={i}>{text(value)}</li>)}</ul></div>)}
    </div>)}
    {versions.length > 0 && <div><span>Cited files, as they were when read</span><ul>{versions.map(version => <li key={version.sha256}>{version.name || 'Document'}{version.version ? `, version ${version.version}` : ''} <button type="button" className="pc-link-btn" disabled={!!downloading} onClick={() => void download(version)}>{downloading === version.sha256 ? 'Downloading…' : 'Download'}</button></li>)}</ul></div>}
    {result.modelProvenance?.runId && <p>Run {result.modelProvenance.runId}</p>}
    {error && <p role="alert">{error}</p>}
  </details>;
}
