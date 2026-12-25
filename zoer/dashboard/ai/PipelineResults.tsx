import { useQuery } from '@tanstack/react-query';
import { plural } from '../format';
import { StatusBadge } from '../host-ui';
import { sql } from '../procurement/display';
import { carriedSentence } from '../review-workspace/reviewed-work';
import { Loadable } from '../ui/Panel';

const RESULT_SQL = "SELECT s.record_id AS recordId, s.status, s.quality, s.summary, s.error, json_extract(r.data,'$.title') AS title, (SELECT count(*) FROM procurement_requirements q WHERE q.stage_run_id=s.id) AS requirements FROM procurement_stage_runs s LEFT JOIN records r ON r.id=s.record_id WHERE s.run_id=? ORDER BY s.started_at, s.id LIMIT 60";
type Row = { recordId: string; status: string; quality: string | null; summary: string | null; error: string | null; title: string | null; requirements: number };

/** One line per notice of a triage or extraction run: how it ended, what it found and which earlier reviews it kept. */
export function PipelineResults({ batch, onOpen }: { batch: { id: string; kind: string; status: string; completed?: number }; onOpen(recordId: string): void }) {
  const extract = batch.kind === 'procurement-extract';
  const rows = useQuery({ queryKey: ['procurement', 'pipeline-results', batch.id, batch.status, batch.completed], queryFn: async () => (await sql(RESULT_SQL, [batch.id])) as Row[] });
  return <Loadable query={rows as any} what="the results">{(list: Row[]) => !list.length ? <p className="research-note">No notice has finished in this run yet.</p>
    : <ul className="ai-results">{list.map(row => <li key={row.recordId}>
      <button type="button" className="research-link" onClick={() => onOpen(row.recordId)}>{row.title || row.recordId}</button>
      <StatusBadge tone={row.status === 'failed' ? 'error' : row.status === 'succeeded' ? row.quality === 'needs_review' ? 'warning' : 'success' : 'neutral'}>{row.status === 'failed' ? 'Failed' : row.status === 'succeeded' ? row.quality === 'needs_review' ? 'Needs review' : 'Done' : row.status.replace(/_/g, ' ')}</StatusBadge>
      <span>{row.error || [extract && row.status === 'succeeded' ? `${plural(Number(row.requirements) || 0, 'requirement')} found.` : '', carriedSentence(row.summary)].filter(Boolean).join(' ')}</span>
    </li>)}</ul>}</Loadable>;
}
