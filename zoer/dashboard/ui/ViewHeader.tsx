import type { ReactNode } from 'react';
import './ui.css';

/** A view's title line: one `h1`, an optional count or note, and its actions. `quiet` keeps it for screen readers only. */
export function ViewHeader({ title, note, actions, quiet = false }: { title: string; note?: ReactNode; actions?: ReactNode; quiet?: boolean }) {
  if (quiet) return <h1 className="sr-only">{title}</h1>;
  return <header className="ui-view-head"><div><h1>{title}</h1>{note && <p>{note}</p>}</div>{actions && <div className="ui-view-actions">{actions}</div>}</header>;
}
