import { plainError } from '../error-text';
import { linkState, type LinkState } from './status-data';

export const STATE_TEXT: Record<Exclude<LinkState, 'saved'>, string> = { never: 'Not tried yet', failed: 'Failed', waiting: 'Waiting for a browser check' };
const ORDER: Record<LinkState, number> = { waiting: 0, failed: 1, never: 2, saved: 3 };

/** The host's message for an attachment over its 150 MiB download limit (also matched by error-text.ts). */
/** Over Zoer's 150 MiB cap, or over the plugin's own download limit (`download_max_mib`). */
export const TOO_LARGE_ERROR = /exceeds the \d+ MiB limit|Larger than your download limit/i;
/** Shown on the notice itself, next to the steps that fix it. */
export const TOO_LARGE_HERE = 'This file is larger than Zoer downloads by itself. Download it from BC Bid, then add it here.';

/**
 * Per-file state of a notice's attachment links (pure, for tests): missing first, each with its plain reason.
 * `documentId` is the failed row a person's own copy completes; `tooLarge` marks files over the download limit.
 */
export function noticeFileRows(attachments: unknown, documents: { id?: string; url?: string; status: string; error?: string | null }[]) {
  const links = Array.isArray(attachments) ? attachments.filter((item: any) => item && typeof item.url === 'string') as { url: string; name?: string; size?:number }[] : [];
  const unique = [...new Map(links.map(link => [link.url, link])).values()];
  return unique.map(link => {
    const rows = documents.filter(doc => doc.url === link.url);
    const { state, error } = linkState(rows.map(doc => ({ status: doc.status, error: doc.error ?? null })));
    const failedId = state === 'failed' ? rows.find(doc => doc.status === 'failed' && typeof doc.id === 'string')?.id : undefined;
    const tooLarge = state === 'failed' && TOO_LARGE_ERROR.test(error ?? '');
    return { url: link.url, ...(link.size !== undefined ? {size:link.size} : {}), name: link.name || link.url, state,
      reason: tooLarge ? TOO_LARGE_HERE : state === 'failed' || state === 'waiting' ? plainError(error) || null : null,
      ...(failedId ? { documentId: failedId } : {}), tooLarge };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state]);
}

