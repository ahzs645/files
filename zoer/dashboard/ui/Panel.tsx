import type { ReactNode } from 'react';

/** A titled block with an optional note under its heading. */
export function Panel({ title, note, children, className }: { title: string; note?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`rw-panel${className ? ' ' + className : ''}`} aria-label={title}><header><h2>{title}</h2>{note && <p>{note}</p>}</header>{children}</section>;
}
/** Explicit loading and error states: a failed read never renders as zero. */
export function Loadable<T>({ query, children, what }: { query: { isPending: boolean; isError: boolean; error: Error | null; data: T | undefined; refetch: () => unknown }; children: (data: T) => ReactNode; what: string }) {
  if (query.isPending) return <p className="rw-muted" role="status">Loading {what}…</p>;
  if (query.isError || query.data === undefined) return <p className="rw-error" role="alert">Could not load {what}: {query.error?.message ?? 'no result'}. Counts are not shown as zero. <button type="button" className="pc-link-btn" onClick={() => void query.refetch()}>Retry</button></p>;
  return <>{children(query.data)}</>;
}
