import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { FIELD_GROUPS, renderValue, type RenderState, type ValueType } from '@bcbid/procurement-core';
import { Btn, Modal, Select } from '@zoer/plugin-ui/controls';
import { Hint } from '../host-ui';
import { SearchInput } from '../../../apps/dashboard/src/components/ui/SearchInput';
import { navigatePlugin, patchPluginQuery, pluginHref, usePluginLocation, usePluginQuery } from '../navigation';
import { useCapabilities } from '../capabilities';
import { count as n, plural } from '../format';
import { REVIEW_KEY, useReviewWorkspace } from './actions';
import { useReviewAction } from './DecisionHeader';
import { when } from './notice-queries';
import {
  FIELD_STATUSES, GROUP_TEXT, PROMOTION_MIN_RECORDS, fieldGroupOf, fieldMatches, likelyDuplicate, PROMOTION_MIN_TYPED, STATUS_HINT, STATUS_TEXT, fieldActions, fieldStats, groupText, mergeTargets, readFieldDefs, readFieldSamples, readFieldStats,
  suggestPromotion, typedShare, valueTypeText, type FieldDef, type FieldStats, type FieldStatus,
} from './fields-queries';
import './review.css';

const PAGE = 40;
const noticeHref = (id: string) => `/procurement?notice=${encodeURIComponent(id)}`;
const isStatus = (value: unknown): value is FieldStatus => FIELD_STATUSES.includes(value as FieldStatus);
const STATUS_TONE: Record<FieldStatus, string> = { discovered: 'needs_information', canonical: 'supported', merged: 'neutral', retired: 'stale' };

/**
 * Setup › Fields: the field registry (schema v3). Every field the AI reads, discovered ones first, with how
 * often notices state it and a few quotes. People promote, merge or retire fields here; the AI never registers one.
 */
export function FieldsPage() {
  const location = usePluginLocation(), params = new URLSearchParams(location.split('?')[1] ?? '');
  const status = isStatus(params.get('status')) ? params.get('status') as FieldStatus : null, group = params.get('group') || null;
  const workspace = useReviewWorkspace(), available = !!workspace.data?.available, { writes } = useCapabilities();
  const defs = useQuery({ queryKey: [...REVIEW_KEY, 'fields', 'defs'], enabled: available, queryFn: readFieldDefs });
  const stats = useQuery({ queryKey: [...REVIEW_KEY, 'fields', 'stats'], enabled: available && !!defs.data, queryFn: readFieldStats });
  const [shown, setShown] = useState(PAGE), [done, setDone] = useState(''), [search, setSearchParam] = usePluginQuery('search');

  if (workspace.isPending) return <p role="status" className="rw-o-muted">Checking the review workspace…</p>;
  if (!available) return <div className="rw-upgrade" role="status">{workspace.data?.reason ?? 'Update Zoer to use the review workspace.'}</div>;
  if (defs.isPending) return <p role="status" className="rw-o-muted">Loading fields…</p>;
  if (defs.isError) return <p role="alert" className="rw-error">Could not load fields: {defs.error.message} <button type="button" onClick={() => void defs.refetch()}>Retry</button></p>;
  if (defs.data === null) return <section className="rw-eg-page" aria-labelledby="rw-fd-title"><header className="rw-eg-head"><div><h1 id="rw-fd-title">Fields</h1></div></header>
    <div className="rw-upgrade" role="status">This catalog has no field registry yet. Update Zoer so the catalog reaches schema 3; registered and AI-discovered fields then appear here.</div></section>;

  const all = defs.data;
  // Search narrows every list and its counts, so a chip never offers fields the search hides.
  const found = all.filter(def => fieldMatches(def, search));
  const byStatus = status ? found.filter(def => def.status === status) : found;
  const list = group ? byStatus.filter(def => fieldGroupOf(def) === group) : byStatus;
  const counts = Object.fromEntries(FIELD_STATUSES.map(key => [key, found.filter(def => def.status === key).length])) as Record<FieldStatus, number>;
  const groups = FIELD_GROUPS.map(key => ({ key, n: byStatus.filter(def => fieldGroupOf(def) === key).length })).filter(g => g.n > 0);
  const duplicates = all.filter(def => likelyDuplicate(def, all)).length;
  const statsOf = (def: FieldDef) => fieldStats(def, stats.data?.get(def.key));
  const setStatus = (next: FieldStatus | null) => { setShown(PAGE); setDone(''); patchPluginQuery({ status: next, group: null }, 'push'); };
  const setGroup = (next: string | null) => { setShown(PAGE); setDone(''); patchPluginQuery({ group: next }, 'push'); };
  const setSearch = (value: string) => { setShown(PAGE); setSearchParam(value); };

  return <section className="rw-eg-page" aria-labelledby="rw-fd-title">
    <header className="rw-eg-head">
      <div><h1 id="rw-fd-title">Fields</h1><p className="rw-o-muted">Every field the AI reads from notices and documents. Registered fields are asked for in every extraction. Discovered fields were proposed by the AI while reading; a person decides whether to promote, merge or retire them.</p></div>
      {writes && <Recheck onDone={setDone} />}
    </header>
    <div className="rw-fd-search"><SearchInput value={search} onChange={setSearch} placeholder="Search fields by name, key or description" /></div>
    <div className="rw-eg-filters" role="group" aria-label="Field status">
      <button type="button" className="pc-chip" aria-pressed={!status} onClick={() => setStatus(null)}>All · {n(found.length)}</button>
      {FIELD_STATUSES.filter(key => counts[key] > 0 || key === 'discovered').map(key => <Hint key={key} content={STATUS_HINT[key]} action><button type="button" className="pc-chip" aria-pressed={status === key} onClick={() => setStatus(status === key ? null : key)}>{STATUS_TEXT[key]} · {n(counts[key])}</button></Hint>)}
    </div>
    {groups.length > 1 && <div className="rw-eg-filters" role="group" aria-label="Field category">
      <button type="button" className="pc-chip" aria-pressed={!group} onClick={() => setGroup(null)}>Every category</button>
      {groups.map(g => <button key={g.key} type="button" className="pc-chip" aria-pressed={group === g.key} onClick={() => setGroup(group === g.key ? null : g.key)}>{GROUP_TEXT[g.key] ?? g.key} · {n(g.n)}</button>)}
    </div>}
    {duplicates > 0 && <p className="rw-note" role="note">{plural(duplicates, 'discovered field')} look{duplicates === 1 ? 's' : ''} like another spelling of an existing field. Each shows “Looks like…” with a one-step merge.</p>}
    {stats.isError && <p role="alert" className="rw-error">Could not count observations: {stats.error.message}. Promotion suggestions are not shown.</p>}
    {done && <p role="status" className="rw-note">{done}</p>}
    {!list.length ? <div className="procurement-empty">
      <h2>{search ? `No field matches “${search}”` : status === 'discovered' ? 'No discovered fields yet' : 'No fields with this status'}</h2>
      <p>{search ? 'Search looks in field names, keys, aliases and descriptions.' : status === 'discovered' ? 'The AI proposes a field when a document states something the registry has no field for. Proposals appear here after extraction runs with the field registry.' : 'Choose another status.'}</p>
      {search && <div className="procurement-actions"><Btn size="sm" variant="secondary" onClick={() => setSearch('')}>Clear search</Btn></div>}
    </div> : <>
      <ul className="rw-fd-list" aria-label={`${status ? STATUS_TEXT[status] : 'All'} fields`}>
        {list.slice(0, shown).map(def => <FieldItem key={def.key} def={def} defs={all} stats={stats.data ? statsOf(def) : null} writes={writes} onDone={setDone} />)}
      </ul>
      {list.length > shown && <div className="procurement-actions"><Btn size="sm" variant="secondary" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more of {n(list.length - shown)}</Btn></div>}
    </>}
  </section>;
}

function FieldItem({ def, defs, stats, writes, onDone }: { def: FieldDef; defs: FieldDef[]; stats: FieldStats | null; writes: boolean; onDone(message: string): void }) {
  // Example quotes are opt-in: open by default they made the list a wall of quotes.
  const [open, setOpen] = useState(false), [dialog, setDialog] = useState<'promote' | 'merge' | 'retire' | null>(null);
  const suggested = !!stats && suggestPromotion(def, stats), share = stats ? typedShare(stats) : null, can = fieldActions(def);
  const target = def.mergedInto ? defs.find(item => item.key === def.mergedInto) : null, twin = likelyDuplicate(def, defs);
  const meta = [valueTypeText(def.valueType), groupText(fieldGroupOf(def)), def.seenRecords ? `seen in ${plural(def.seenRecords, 'notice')}` : 'not seen in a current extraction', def.seenObservations ? plural(def.seenObservations, 'observation') : '',
    share !== null && stats?.observations ? `${share}% a valid ${valueTypeText(def.valueType).toLowerCase()}` : '', def.firstSeenAt ? `first seen ${when(def.firstSeenAt)}` : ''].filter(Boolean);
  return <li className="rw-panel rw-fd-item" data-status={def.status}>
    <div className="rw-panel-head">
      <div className="rw-fd-name"><strong>{def.label}</strong> <code>{def.key}</code></div>
      <div className="rw-chips">
        <Hint content={STATUS_HINT[def.status]}><span className="rw-chip" data-tone={STATUS_TONE[def.status]}><b>{STATUS_TEXT[def.status]}</b></span></Hint>
        {suggested && <Hint content={`Seen in at least ${PROMOTION_MIN_RECORDS} notices, and at least ${Math.round(PROMOTION_MIN_TYPED * 100)}% of its observations are a valid ${valueTypeText(def.valueType).toLowerCase()}. Promoting is still your call.`}><span className="rw-chip" data-tone="supported"><b>Suggest promoting</b></span></Hint>}
      </div>
    </div>
    <p className="rw-note">{meta.join(' · ')}</p>
    {def.description && <p className="rw-fd-description">{def.description}</p>}
    {def.status === 'merged' && <p className="rw-note">Merged into {target ? <><strong>{target.label}</strong> <code>{target.key}</code></> : <code>{def.mergedInto}</code>}; its observations count there.</p>}
    {twin && <p className="rw-note">Looks like the same field as <strong>{twin.label}</strong> <code>{twin.key}</code>{twin.status === 'canonical' ? ' (registered)' : ''}.{writes && can.merge && <> <button type="button" className="pc-link-btn" onClick={() => setDialog('merge')}>Merge into {twin.label}</button></>}</p>}
    {def.aliases.length > 0 && <p className="rw-note rw-fd-aliases">Also read as: {def.aliases.map((alias, i) => <span key={alias}>{i ? ', ' : ''}<code>{alias}</code></span>)}</p>}
    {def.promotedAt && <p className="rw-note">Registered {when(def.promotedAt)}{def.promotedBy ? ` by ${def.promotedBy}` : ''}.</p>}
    {(def.status === 'canonical' || def.status === 'discovered') && <SeveralValues def={def} writes={writes} onDone={onDone} />}
    <div className="rw-actions">
      <button type="button" className="pc-link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide examples' : 'Show examples'}</button>
      {writes && can.promote && <Btn size="sm" variant={suggested ? 'primary' : 'secondary'} onClick={() => setDialog('promote')}>Promote…</Btn>}
      {writes && can.merge && <Btn size="sm" variant="secondary" onClick={() => setDialog('merge')}>Merge into…</Btn>}
      {writes && can.retire && <Btn size="sm" variant="ghost" onClick={() => setDialog('retire')}>Retire…</Btn>}
    </div>
    {open && <Samples def={def} />}
    {dialog === 'promote' && <PromoteDialog def={def} onClose={() => setDialog(null)} onDone={message => { setDialog(null); onDone(message); }} />}
    {dialog === 'merge' && <MergeDialog def={def} defs={defs} initial={twin?.key ?? ''} onClose={() => setDialog(null)} onDone={message => { setDialog(null); onDone(message); }} />}
    {dialog === 'retire' && <RetireDialog def={def} onClose={() => setDialog(null)} onDone={message => { setDialog(null); onDone(message); }} />}
  </li>;
}

/**
 * Whether different statements add up (several dam sites, two reference requirements) or disagree (two closing
 * dates). Changing it re-resolves every notice with the field; no AI calls.
 */
function SeveralValues({ def, writes, onDone }: { def: FieldDef; writes: boolean; onDone(message: string): void }) {
  const action = useReviewAction(), multiple = !!def.config.multiple;
  const flip = async () => {
    const result = await action.run('multiple', { op: 'field.configure', key: def.key, expectedVersion: def.version, multiple: !multiple }) as { reconciled?: number } | null;
    if (result) onDone(`${def.label} ${multiple ? 'now holds one value; different statements show as a disagreement' : 'now keeps every value as a list'}${result.reconciled ? `; ${plural(result.reconciled, 'notice')} updated` : ''}.`);
  };
  return <p className="rw-note rw-fd-multiple">
    {multiple ? 'Several values: different statements add up into a list.' : 'One value: different statements show as a disagreement to settle.'}
    {writes && <> <button type="button" className="pc-link-btn" disabled={!!action.busy} onClick={() => void flip()}>{action.busy ? 'Saving…' : multiple ? 'Make it one value' : 'Allow several values'}</button></>}
    {action.error && <span className="rw-error" role="alert"> {action.error}</span>}
  </p>;
}

/** Up to three observations from different notices, quoted ones first. */
function Samples({ def }: { def: FieldDef }) {
  const samples = useQuery({ queryKey: [...REVIEW_KEY, 'fields', 'samples', def.key], queryFn: () => readFieldSamples(def.key) });
  if (samples.isPending) return <p role="status" className="rw-o-muted">Loading examples…</p>;
  if (samples.isError) return <p role="alert" className="rw-error">Could not load examples: {samples.error.message}</p>;
  if (!samples.data.length) return <p className="rw-note">No current extraction states this field.</p>;
  return <ul className="rw-fd-samples">{samples.data.map(sample => {
    const value = renderValue({ key: def.key, label: def.label, valueType: def.valueType }, sample.value, sample.status as RenderState, (sample.valueType ?? null) as ValueType | null);
    return <li key={sample.id}>
      {sample.quote ? <blockquote>“{sample.quote.length > 280 ? `${sample.quote.slice(0, 280)}…` : sample.quote}”</blockquote> : <p className="rw-note">No quote recorded.</p>}
      <small className="rw-note">
        <a href={pluginHref(noticeHref(sample.recordId))} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey) { event.preventDefault(); navigatePlugin(noticeHref(sample.recordId)); } }}>{sample.title}</a>
        {' · '}{value.text}{sample.qualifier ? ` (${sample.qualifier})` : ''}{sample.proposedLabel && sample.proposedLabel !== def.label ? ` · proposed as “${sample.proposedLabel}”` : ''}
      </small>
    </li>;
  })}</ul>;
}

function PromoteDialog({ def, onClose, onDone }: { def: FieldDef; onClose(): void; onDone(message: string): void }) {
  const action = useReviewAction();
  const [label, setLabel] = useState(def.label), [description, setDescription] = useState(def.description), [group, setGroup] = useState(def.groupKey ?? fieldGroupOf(def));
  const busy = !!action.busy, valid = label.trim().length >= 1 && label.length <= 200 && description.length <= 2000;
  const save = async () => {
    const result = await action.run('promote', { op: 'field.promote', key: def.key, expectedVersion: def.version, ...(label.trim() !== def.label ? { label: label.trim() } : {}), ...(description !== def.description ? { description } : {}), ...(group !== (def.groupKey ?? '') ? { groupKey: group || null } : {}) });
    if (result) onDone(`Promoted ${label.trim()} to a registered field. Extractions from now on ask for it; notices already read are not re-read.`);
  };
  return <Modal fit title={`Promote “${def.label}”`} mobileSheet onClose={() => { if (!busy) onClose(); }} footer={<div className="rw-actions">
    <Btn variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
    <Btn disabled={busy || !valid} loading={busy} onClick={() => void save()}>{busy ? 'Promoting…' : 'Promote field'}</Btn>
  </div>}>
    <div className="rw-form">
      <p className="rw-note">Promoting registers the field: every extraction from now on asks for it. Notices already read keep their values until they are extracted again.</p>
      <label className="rw-field"><span>Label</span><input type="text" value={label} maxLength={200} disabled={busy} onChange={event => setLabel(event.target.value)} /></label>
      <label className="rw-field"><span>Description (shown to the AI)</span><textarea rows={3} value={description} maxLength={2000} disabled={busy} onChange={event => setDescription(event.target.value)} /></label>
      <label className="rw-field"><span>Group</span><Select aria-label="Field group" presentation="dropdown" searchable={false} value={group} disabled={busy} onChange={event => setGroup(event.target.value)}><option value="">No group</option>{FIELD_GROUPS.map(key => <option key={key} value={key}>{groupText(key)}</option>)}</Select></label>
      <p className="rw-note">Value type: {valueTypeText(def.valueType)}. The type comes from the AI’s proposal and can’t be changed here; merge into a field of the right type instead.</p>
      {action.error && <p role="alert" className="rw-error">{action.error}</p>}
    </div>
  </Modal>;
}

function MergeDialog({ def, defs, initial = '', onClose, onDone }: { def: FieldDef; defs: FieldDef[]; initial?: string; onClose(): void; onDone(message: string): void }) {
  const action = useReviewAction(), targets = mergeTargets(def, defs);
  const [into, setInto] = useState(initial), busy = !!action.busy, target = targets.find(item => item.key === into);
  const save = async () => {
    const result = await action.run('merge', { op: 'field.merge', key: def.key, into, expectedVersion: def.version }) as { reconciled?: number } | null;
    if (result) onDone(`Merged ${def.label} into ${target?.label ?? into}. ${typeof result === 'object' && typeof result.reconciled === 'number' ? `${plural(result.reconciled, 'notice')} re-resolved.` : ''}`.trim());
  };
  return <Modal fit title={`Merge “${def.label}”`} mobileSheet onClose={() => { if (!busy) onClose(); }} footer={<div className="rw-actions">
    <Btn variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
    <Btn disabled={busy || !target} loading={busy} onClick={() => void save()}>{busy ? 'Merging…' : target ? `Merge into ${target.label}` : 'Merge'}</Btn>
  </div>}>
    <div className="rw-form">
      <p className="rw-note">From now on, observations of <code>{def.key}</code> count as the field you choose, and its key becomes an alias of it. Notices that stated it are re-resolved now; no document is re-read. This can’t be undone here.</p>
      {targets.length ? <label className="rw-field"><span>Merge into</span><Select aria-label="Field to merge into" searchable value={into} disabled={busy} onChange={event => setInto(event.target.value)}>
        <option value="" disabled>Choose a field</option>
        {targets.map(item => <option key={item.key} value={item.key}>{item.label} ({item.key}{item.status === 'discovered' ? ', discovered' : ''})</option>)}
      </Select></label> : <p className="rw-note">No active field accepts {valueTypeText(def.valueType).toLowerCase()} values, so this field can’t be merged yet.</p>}
      {action.error && <p role="alert" className="rw-error">{action.error}</p>}
    </div>
  </Modal>;
}

function RetireDialog({ def, onClose, onDone }: { def: FieldDef; onClose(): void; onDone(message: string): void }) {
  const action = useReviewAction(), busy = !!action.busy;
  const save = async () => {
    const result = await action.run('retire', { op: 'field.retire', key: def.key, expectedVersion: def.version });
    if (result) onDone(`Retired ${def.label}. It is no longer extracted or resolved; its observations stay as history.`);
  };
  return <Modal fit title={`Retire “${def.label}”?`} mobileSheet onClose={() => { if (!busy) onClose(); }} footer={<div className="rw-actions">
    <Btn variant="secondary" disabled={busy} onClick={onClose}>Cancel</Btn>
    <Btn variant="danger" disabled={busy} loading={busy} onClick={() => void save()}>{busy ? 'Retiring…' : 'Retire field'}</Btn>
  </div>}>
    <div className="rw-form">
      <p>Extraction stops asking for <code>{def.key}</code> and notices no longer show a value for it. {def.seenObservations ? `Its ${plural(def.seenObservations, 'observation')} stay as history.` : ''}</p>
      {action.error && <p role="alert" className="rw-error">{action.error}</p>}
    </div>
  </Modal>;
}

/** Re-resolves every extracted notice's values from what was already read (no AI calls, no documents re-read). */
function Recheck({ onDone }: { onDone(message: string): void }) {
  const action = useReviewAction();
  const run = async () => {
    const result = await action.run('reconcile', { op: 'field.reconcile' }) as { reconciled?: number; conflicting?: number } | null;
    if (result) onDone(`Re-checked ${plural(result.reconciled ?? 0, 'notice')} from their saved extractions${result.conflicting ? `; ${plural(result.conflicting, 'value')} still disagree` : ''}. No documents were re-read.`);
  };
  return <div className="rw-actions">
    <Hint content="Resolves every extracted notice's field values again from what was already read, using the current fields and rules. Costs nothing: no AI calls."><Btn size="sm" variant="secondary" disabled={!!action.busy} loading={action.busy === 'reconcile'} onClick={() => void run()}>Re-check values</Btn></Hint>
    {action.error && <p role="alert" className="rw-error">{action.error}</p>}
  </div>;
}
