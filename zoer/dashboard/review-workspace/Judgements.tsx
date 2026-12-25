import { Hint } from '../host-ui';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn, Select } from '@zoer/plugin-ui/controls';
import { useCapabilities } from '../capabilities';
import type { WriteOp } from './actions';
import { Chip } from './decision-parts';
import { JUDGEMENT_DIMENSIONS, JUDGEMENT_LABELS, noticeKey, readJudgements, when, type JudgementRow } from './notice-queries';
import { label } from './queries';
import { useReviewAction } from './review-action';

/** The reviewer's own judgement per dimension for the active profile, kept apart from AI output. */
export function Judgements({ recordId, profileVersionId, profileName }: { recordId: string; profileVersionId: string; profileName: string }) {
  const judgements = useQuery({ queryKey: noticeKey(recordId, 'judgements', profileVersionId), queryFn: () => readJudgements(recordId, profileVersionId) });
  const [editing, setEditing] = useState(''), { writes } = useCapabilities();
  const editingDimension = JUDGEMENT_DIMENSIONS.find(d => d.id === editing) ?? null;
  return <section className="rw-panel" aria-labelledby={`rw-judge-${recordId}`}>
    <h3 id={`rw-judge-${recordId}`}>Your judgement for {profileName || 'this profile'}</h3>
    <p className="rw-note">Recorded separately from AI output; delivery stays unknown until judged.</p>
    {judgements.isPending ? <p className="rw-muted" role="status">Loading judgements…</p> : judgements.data === null ? <p className="rw-note">Update Zoer to record delivery, response, commercial and partner judgements.</p> :
      <div className="rw-table-wrap"><table className="rw-table rw-text rw-nd-judge-table">
        <thead><tr><th>Dimension</th><th>Value</th><th>Note</th>{writes && <th aria-hidden="true"></th>}</tr></thead>
        <tbody>{JUDGEMENT_DIMENSIONS.map(dimension => {
          const current = judgements.data?.find(row => row.dimension === dimension.id) ?? null;
          return <tr key={dimension.id}>
            <th>{dimension.name}</th>
            <td>{current ? <Chip value={current.value} text={JUDGEMENT_LABELS[current.value] ?? label(current.value)} /> : <span className="rw-chip" data-tone="neutral"><b>Not judged</b></span>}</td>
            <td className="rw-nd-judge-note"><Hint content={current ? `${current.note} — ${current.reviewer}, ${when(current.updatedAt)}` : undefined}><span>{current ? `${current.note} — ${current.reviewer}, ${when(current.updatedAt)}` : '—'}</span></Hint></td>
            {writes && <td><Btn size="sm" variant="ghost" aria-label={`Edit ${dimension.name}`} onClick={() => setEditing(editing === dimension.id ? '' : dimension.id)}>{current ? 'Edit' : 'Judge'}</Btn></td>}
          </tr>;
        })}</tbody>
      </table></div>}
    {writes && editingDimension && <JudgementEditor recordId={recordId} profileVersionId={profileVersionId} dimension={editingDimension} current={judgements.data?.find(row => row.dimension === editingDimension.id) ?? null} onClose={() => setEditing('')} />}
  </section>;
}

function JudgementEditor({ recordId, profileVersionId, dimension, current, onClose }: { recordId: string; profileVersionId: string; dimension: typeof JUDGEMENT_DIMENSIONS[number]; current: JudgementRow | null; onClose(): void }) {
  const [value, setValue] = useState(current?.value ?? dimension.values[0]), [note, setNote] = useState('');
  const action = useReviewAction();
  const save = async () => { if (await action.run('judge', { op: 'judgement.set', recordId, profileVersionId, dimension: dimension.id, value, note: note.trim(), expectedRevision: current?.revision ?? 0 } as unknown as WriteOp)) onClose(); };
  return <form className="rw-form rw-card" onSubmit={event => { event.preventDefault(); if (note.trim().length >= 3) void save(); }}>
    <label className="rw-field"><span>{dimension.name}</span><Select aria-label={dimension.name} presentation="dropdown" searchable={false} value={value} disabled={!!action.busy} onChange={event => setValue(event.target.value)}>{dimension.values.map(item => <option key={item} value={item}>{JUDGEMENT_LABELS[item] ?? label(item)}</option>)}</Select></label>
    <label className="rw-field"><span>Why (required)</span><textarea rows={2} maxLength={2000} value={note} disabled={!!action.busy} onChange={event => setNote(event.target.value)} placeholder="The basis for this judgement: capacity, schedule, partner confirmation…" /></label>
    <div className="rw-actions"><Btn size="sm" type="submit" disabled={!!action.busy || note.trim().length < 3} loading={!!action.busy}>Save judgement</Btn><Btn size="sm" variant="ghost" disabled={!!action.busy} onClick={onClose}>Cancel</Btn></div>
    {action.error && <p role="alert" className="rw-error">{action.error}</p>}
  </form>;
}
