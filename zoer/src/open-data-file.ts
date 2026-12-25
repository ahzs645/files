import { ConnectorError, httpFailure } from './connectors/errors';
import type { Host } from './procurement-collection';

/**
 * Reads one published open-data file in full. Zoer returns at most 20 MiB per response, so a larger file is read as
 * consecutive byte ranges and put back together. Every part must belong to the same published version (ETag and total
 * size): a file replaced part-way is a temporary failure, never a mix of two versions.
 *
 * The action's declared response limit stays as it is on purpose: raising it would change the action's approved
 * contract, and Zoer turns off schedules whose contract changed.
 */
export const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;
/** 8 MiB per part: about 11 MiB of base64 on the worker's input at a time. */
export const PART_BYTES = 8 * 1024 * 1024;
/** The largest file read in parts. CanadaBuys fiscal-year files were 8 to 29 MB on 2026-12-25; its "Complete" files are over 60 MB. */
export const MAX_FILE_BYTES = 48 * 1024 * 1024;

export type OpenDataFile =
  | { status: 'read'; bytes: Buffer; lastModified: string | null; parts: number }
  | { status: 'not_found' }
  /** `host`: this Zoer is too old to pass the Range header on; `size`: over MAX_FILE_BYTES, or the site ignored the range. */
  | { status: 'too_large'; reason: 'host' | 'size'; bytes?: number };

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const messageOf = (error: unknown) => String((error as Error)?.message ?? '');
const overLimit = (error: unknown) => /exceeded its size limit/i.test(messageOf(error));
const rangeRefused = (error: unknown) => /network header range is denied/i.test(messageOf(error));
/** 503 so `transientFailure` retries the step from the first part. */
const changed = (label: string) => new ConnectorError('source_http_error', `${label} was replaced while it was being read. Saved records are kept.`, undefined, { status: 503 });

function body(response: any, label: string): Buffer {
  if (typeof response.bodyBase64 !== 'string' || !BASE64.test(response.bodyBase64)) throw new ConnectorError('source_size', `${label} response is malformed.`);
  return Buffer.from(response.bodyBase64, 'base64');
}

export async function readOpenDataFile(host: Host, { url, label, accept }: { url: string; label: string; accept: string }): Promise<OpenDataFile> {
  const head = await host('network.fetch', { url, method: 'HEAD', headers: {} });
  if (head.status === 404) return { status: 'not_found' };
  if (head.status !== 200) throw httpFailure(label, head.status, head.retryAfterMs);
  const declared = Number(head.headers?.['content-length']), length = Number.isSafeInteger(declared) && declared > 0 ? declared : undefined;
  if (length !== undefined && length > MAX_RESPONSE_BYTES) return length > MAX_FILE_BYTES ? { status: 'too_large', reason: 'size', bytes: length } : readParts(host, url, label, accept, length, head.headers?.etag);
  let response: any;
  try { response = await host('network.fetch', { url, method: 'GET', headers: { accept } }); }
  catch (error) { if (overLimit(error)) return { status: 'too_large', reason: 'size', ...(length ? { bytes: length } : {}) }; throw error; }
  if (response.status !== 200) throw httpFailure(label, response.status, response.retryAfterMs);
  return { status: 'read', bytes: body(response, label), lastModified: response.headers?.['last-modified'] ?? null, parts: 1 };
}

async function readParts(host: Host, url: string, label: string, accept: string, total: number, etag: string | undefined): Promise<OpenDataFile> {
  const bytes = Buffer.allocUnsafe(total);
  let offset = 0, parts = 0, lastModified: string | null = null;
  while (offset < total) {
    const end = Math.min(offset + PART_BYTES, total) - 1;
    let response: any;
    try { response = await host('network.fetch', { url, method: 'GET', headers: { accept, range: `bytes=${offset}-${end}` } }); }
    catch (error) {
      if (rangeRefused(error)) return { status: 'too_large', reason: 'host', bytes: total };
      if (overLimit(error)) return { status: 'too_large', reason: 'size', bytes: total };
      throw error;
    }
    // 416: the file is now shorter than the size it reported. 200: the site sent the whole file (it fits, so it shrank).
    if (response.status === 416 || response.status === 200) throw changed(label);
    if (response.status !== 206) throw httpFailure(label, response.status, response.retryAfterMs);
    if (response.headers?.['content-range'] !== `bytes ${offset}-${end}/${total}` || (etag && response.headers?.etag !== etag)) throw changed(label);
    const part = body(response, label);
    if (part.length !== end - offset + 1) throw new ConnectorError('source_size', `${label} part ${parts + 1} has ${part.length} bytes; expected ${end - offset + 1}.`);
    part.copy(bytes, offset);
    lastModified ??= response.headers?.['last-modified'] ?? null;
    offset = end + 1; parts++;
  }
  return { status: 'read', bytes, lastModified, parts };
}
