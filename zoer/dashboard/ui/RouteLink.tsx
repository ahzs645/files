import type { ReactNode } from 'react';
import { navigatePlugin, pluginHref } from '../navigation';

/** A link to a plugin page: a real address (open in a new tab works) that navigates in place on a plain click. */
export function RouteLink({ to, children, className, label: aria }: { to: string; children: ReactNode; className?: string; label?: string }) {
  return <a href={pluginHref(to)} className={className} aria-label={aria} onClick={event => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); navigatePlugin(to); } }}>{children}</a>;
}
