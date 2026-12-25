import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Btn, Select } from '@zoer/plugin-ui/controls';
import { useCapabilities } from '../capabilities';
import { dueText } from '../procurement/pursuit-tasks';
import { TASK_KINDS, noticeKey, readTasks, taskKindLabel, type NoticeTask } from './notice-queries';
import { useReviewAction } from './review-action';
import './review.css';
import './notice-polish.css';

/** Tasks for one notice: create (owner, due, optional link) and complete/cancel open ones. */
export function TaskPanel({ recordId, preset, onPresetUsed, link }: { recordId: string; preset?: { kind: string; title: string } | null; onPresetUsed?(): void; link?: { type: string; id: string; text: string } }) {
  const tasks = useQuery({ queryKey: noticeKey(recordId, 'tasks'), queryFn: () => readTasks(recordId) });
  const [showClosed, setShowClosed] = useState(false), { writes } = useCapabilities();
  const list = (tasks.data ?? []).filter(task => !link || (task.linkedType === link.type && task.linkedId === link.id));
  const open = list.filter(task => task.status === 'open'), closed = list.filter(task => task.status !== 'open');
  return <section className="rw-panel" id={`rw-tasks-${recordId}${link ? `-${link.id}` : ''}`} aria-label={link ? 'Tasks for this item' : 'Tasks for this notice'}>
    <h3>{link ? 'Tasks for this item' : 'Tasks'}</h3>
    {writes && <TaskCreateForm recordId={recordId} preset={preset} onPresetUsed={onPresetUsed} link={link} />}
    {tasks.error ? <p role="alert" className="rw-error">Could not load tasks: {(tasks.error as Error).message}</p> : tasks.isPending ? <p className="rw-muted" role="status">Loading tasks…</p>
      : !open.length ? <p className="rw-note">No open tasks{link ? ' for this item' : ''}.</p> : <ul className="rw-nd-tasks">{open.map(task => <TaskItem key={task.id} recordId={recordId} task={task} />)}</ul>}
    {closed.length > 0 && <button type="button" className="pc-link-btn rw-nd-toggle" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Hide' : 'Show'} done and cancelled ({closed.length})</button>}
    {showClosed && <ul className="rw-nd-tasks">{closed.map(task => <TaskItem key={task.id} recordId={recordId} task={task} />)}</ul>}
  </section>;
}

function TaskCreateForm({ recordId, preset, onPresetUsed, link }: { recordId: string; preset?: { kind: string; title: string } | null; onPresetUsed?(): void; link?: { type: string; id: string; text: string } }) {
  const [kind, setKind] = useState(link?.type === 'requirement' ? 'resolve_gap' : 'acquire_evidence'), [title, setTitle] = useState(''), [owner, setOwner] = useState(''), [due, setDue] = useState('');
  const action = useReviewAction(), titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (preset) { setKind(preset.kind); setTitle(preset.title); onPresetUsed?.(); titleRef.current?.focus(); } }, [preset]);
  const save = async () => {
    const ok = await action.run('task', { op: 'task.create', recordId, title: title.trim(), kind, ...(link ? { linkedType: link.type, linkedId: link.id } : {}), ...(owner.trim() ? { owner: owner.trim() } : {}), ...(due ? { dueAt: due } : {}), expectedVersion: 0 }, 'Task created.');
    if (ok) { setTitle(''); setOwner(''); setDue(''); }
  };
  return <form className="rw-form" onSubmit={event => { event.preventDefault(); if (title.trim().length >= 3) void save(); }}>
    <div className="rw-row">
      <label className="rw-field"><span>Kind</span><Select aria-label="Task kind" presentation="dropdown" searchable={false} value={kind} disabled={!!action.busy} onChange={event => setKind(event.target.value)}>{TASK_KINDS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</Select></label>
      <label className="rw-field"><span>Task</span><input ref={titleRef} value={title} maxLength={300} disabled={!!action.busy} onChange={event => setTitle(event.target.value)} placeholder={link ? `e.g. Get proof for: ${link.text.slice(0, 40)}` : 'e.g. Download the addendum'} /></label>
    </div>
    <div className="rw-row">
      <label className="rw-field"><span>Owner</span><input value={owner} maxLength={120} disabled={!!action.busy} onChange={event => setOwner(event.target.value)} placeholder="Unassigned" /></label>
      <label className="rw-field"><span>Due</span><input type="date" value={due} disabled={!!action.busy} onChange={event => setDue(event.target.value)} /></label>
      <Btn size="sm" type="submit" variant="secondary" disabled={!!action.busy || title.trim().length < 3} loading={!!action.busy}>Create task</Btn>
    </div>
    {action.error && <p role="alert" className="rw-error">{action.error}</p>}{action.done && <p role="status" className="rw-note">{action.done}</p>}
  </form>;
}

function TaskItem({ recordId, task }: { recordId: string; task: NoticeTask }) {
  const [completing, setCompleting] = useState(false), [note, setNote] = useState(''), { writes } = useCapabilities();
  const action = useReviewAction();
  const update = (status: 'done' | 'cancelled') => action.run(status, { op: 'task.update', taskId: task.id, recordId, status, ...(note.trim() ? { completionNote: note.trim() } : {}), expectedVersion: task.version });
  return <li data-status={task.status}>
    <div><strong>{task.title}</strong> <span className="rw-note">{taskKindLabel(task.kind)} · {task.owner || 'Unassigned'} · {task.dueAt ? `due ${dueText(task.dueAt)}` : 'no due date'}{task.linkedType ? ` · linked ${task.linkedType}` : ''}{task.status !== 'open' ? ` · ${task.status === 'done' ? 'Done' : 'Cancelled'}` : ''}</span></div>
    {task.completionNote && <small className="rw-note">{task.completionNote}</small>}
    {writes && task.status === 'open' && (completing ? <form className="rw-form" onSubmit={event => { event.preventDefault(); if (note.trim().length >= 3) void update('done'); }}>
      <label className="rw-field"><span>What was done (required)</span><input value={note} maxLength={2000} disabled={!!action.busy} onChange={event => setNote(event.target.value)} placeholder="And where the supporting evidence is" /></label>
      <div className="rw-actions"><Btn size="sm" type="submit" disabled={note.trim().length < 3 || !!action.busy} loading={action.busy === 'done'}>Mark done</Btn><Btn size="sm" variant="ghost" onClick={() => setCompleting(false)}>Back</Btn></div>
      <p className="rw-note">Completing a task does not satisfy a requirement until supporting evidence is added and reviewed.</p>
    </form> : <div className="rw-actions"><Btn size="sm" variant="ghost" disabled={!!action.busy} onClick={() => setCompleting(true)}>Complete</Btn><Btn size="sm" variant="ghost" disabled={!!action.busy} loading={action.busy === 'cancelled'} onClick={() => void update('cancelled')}>Cancel task</Btn></div>)}
    {action.error && <p role="alert" className="rw-error">{action.error}</p>}
  </li>;
}
