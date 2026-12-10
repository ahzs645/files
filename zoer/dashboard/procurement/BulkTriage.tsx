import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Btn } from '@zoer/plugin-ui/controls';
import { REVIEW_KEY } from '../review-workspace/actions';
import { BULK_PURSUIT_STAGE, BULK_TRIAGE_MAX, addToPursuits, bulkResultText, shortlistNotices } from './bulk-triage';

/**
 * Browse's everyday triage on the ticked notices: Shortlist, Hide and Add to pursuits. Hide goes through the page's
 * own hide hook, so the Undo bar covers it as it does a single row, and clears the selection (the rows leave the list).
 * Shortlist and Add to pursuits keep the selection, so their result line stays beside it.
 */
export function BulkTriage({ rows, onHide, onDone }: { rows: { id: string; title?: string }[]; onHide(rows: { id: string; title?: string }[]): Promise<void>; onDone(): void }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(''), [note, setNote] = useState<{ text: string; error: boolean } | null>(null);
  const tooMany = rows.length > BULK_TRIAGE_MAX, limit = tooMany ? `Select at most ${BULK_TRIAGE_MAX} notices` : '';
  const run = async (kind: string, work: () => Promise<{ text: string; error: boolean } | null>) => {
    setBusy(kind); setNote(null);
    try { setNote(await work()); }
    catch (error) { setNote({ text: (error as Error).message, error: true }); }
    finally { setBusy(''); await client.invalidateQueries({ queryKey: ['catalog'] }); await client.invalidateQueries({ queryKey: REVIEW_KEY }); }
  };
  const ids = rows.map(row => row.id);
  return <>
    <Btn size="sm" variant="secondary" disabled={!!busy || tooMany} tooltip={limit || 'Shortlist every selected notice'} onClick={() => void run('star', async () => {
      const result = await shortlistNotices(ids, true); return { text: bulkResultText(result, 'Shortlisted', 'already shortlisted'), error: !!result.failed };
    })}>{busy === 'star' ? 'Shortlisting…' : 'Shortlist'}</Btn>
    <Btn size="sm" variant="secondary" disabled={!!busy} tooltip="Hide from lists; Undo appears below" onClick={() => void run('hide', async () => { await onHide(rows); return null; }).then(onDone)}>{busy === 'hide' ? 'Hiding…' : 'Hide'}</Btn>
    <Btn size="sm" variant="secondary" disabled={!!busy || tooMany} tooltip={limit || `Add to Pursuits at ${BULK_PURSUIT_STAGE}; notices already there keep their stage`} onClick={() => void run('pursue', async () => {
      const result = await addToPursuits(ids); return { text: bulkResultText(result, 'Added to Pursuits', 'already in Pursuits or not opportunities'), error: !!result.failed };
    })}>{busy === 'pursue' ? 'Adding…' : 'Add to pursuits'}</Btn>
    {note && <span role={note.error ? 'alert' : 'status'} className={note.error ? 'rw-error' : 'rw-o-muted'}>{note.text}</span>}
  </>;
}
