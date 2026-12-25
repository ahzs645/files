import { useState } from 'react';
import { reviewWrite, useReviewInvalidate, type WriteOp } from './actions';
import { friendly } from './notice-queries';

/** Pending/error state for one durable write, then refresh every review query. */
export function useReviewAction() {
  const invalidate = useReviewInvalidate();
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [done, setDone] = useState('');
  const run = async (name: string, op: WriteOp, success = '') => {
    setBusy(name); setError(''); setDone('');
    try { const result = await reviewWrite(op); await invalidate(); setDone(success); return result ?? true; }
    catch (e) { setError(friendly(e)); return null; } finally { setBusy(''); }
  };
  return { busy, error, done, run, setError };
}
