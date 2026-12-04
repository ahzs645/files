import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ManualFile } from './manual-downloads';

/**
 * Matching files a person downloaded to the files Zoer is missing, by name, before anything is uploaded.
 *
 * A browser saves a BC Bid attachment under its own file name ("EN27TFM021_App III_Bridge Drawings.zip"), while
 * Zoer lists it with the notice's prefix ("EN27TFM021 Documents - EN27TFM021_App III_Bridge Drawings.zip"), and a
 * second copy of the same download gets " (1)". A file matches when its name equals the listed name, or the listed
 * name's last " - " part, after those differences; the extensions must agree when both have one. Files the person
 * took over win a tie, since that is what "Open next" does; anything still ambiguous or unmatched is never
 * uploaded on a guess.
 */
const EXTENSION = /\.([a-z0-9]{1,8})$/i;
export const extensionOf = (name: string) => EXTENSION.exec(name.trim())?.[1]?.toLowerCase() ?? '';
/** Compare stems with consistent word and hyphen separators, ignoring a browser’s numbered copy suffix. */
export function normalName(name: string) {
  // BC Bid can replace parentheses and filename punctuation with underscores on download.
  return name.trim().replace(EXTENSION, '').replace(/[\s_]+\(\d{1,3}\)$/, '').normalize('NFKC').toLowerCase()
    .replace(/[\\/:*?"<>|()\s_]+/g, ' ').replace(/\s*-\s*/g, ' - ').trim();
}
/**
 * The names a listed attachment can be saved under: its full name and every tail after a " - " (BC Bid prefixes the
 * file's own name, which may itself contain " - ", with the notice's document group).
 */
export function listedNames(name: string) {
  const full = normalName(name), parts = full.split(' - ');
  const tails = parts.slice(1).map((_, index) => parts.slice(index + 1).join(' - ').trim()).filter(tail => tail.length >= 4);
  return [...new Set([full, ...tails])];
}

export type MatchState = 'matched' | 'ambiguous' | 'unmatched' | 'duplicate' | 'saved' | 'repeat';
export interface Chosen { file: File; sha256?: string }
export interface BatchMatch { file: File; state: MatchState; target?: ManualFile; candidates: ManualFile[]; note: string }

/** Keep only one slice in memory while fingerprinting a large local download. */
export async function fileChecksum(file: Blob, signal?: AbortSignal) {
  const chunkSize = 2 * 1024 * 1024;
  const digest = sha256.create();
  for (let offset = 0; offset < file.size; offset += chunkSize) {
    signal?.throwIfAborted();
    digest.update(new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer()));
  }
  return bytesToHex(digest.digest());
}

// Only a leading ISO date may be dropped from a downloaded name. Bid numbers, revision numbers and dates
// inside the filename still identify the attachment.
function undatedLabel(name: string) {
  return /^\d{4} - (?:0[1-9]|1[0-2]) - (?:0[1-9]|[12]\d|3[01]) - (.+)$/.exec(name)?.[1];
}

/** The host searches literal substrings. Use a word shared by the download and its possible catalog labels,
 * then check the complete names in candidatesFor. */
export function fileSearchTerm(fileName: string) {
  const name = normalName(fileName);
  const words = (undatedLabel(name) ?? name).match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.reduce((longest, word) => word.length > longest.length ? word : longest, '').slice(0, 200);
}

/** Candidates for one downloaded file among the missing files. Prefer a match retaining the date. */
export function candidatesFor(fileName: string, missing: readonly ManualFile[], allowDatePrefix = true) {
  const name = normalName(fileName), extension = extensionOf(fileName);
  const compatible = missing.filter(item => {
    const listed = extensionOf(item.name);
    return !extension || !listed || listed === extension;
  });
  const matching = compatible.filter(item => listedNames(item.name).includes(name));
  if (matching.length || !allowDatePrefix) return matching;
  const label = undatedLabel(name);
  return label ? compatible.filter(item => normalName(item.name) === label) : [];
}

/**
 * Pure: what to do with each chosen file. `savedHashes` maps a SHA-256 already saved in Zoer to that file's name,
 * so the same bytes are never added twice; two chosen files with the same bytes upload once.
 */
export function matchBatch(chosen: readonly Chosen[], missing: readonly ManualFile[], savedHashes: ReadonlyMap<string, string> = new Map()): BatchMatch[] {
  const claimed = new Map<string, Chosen>();
  const key = (item: ManualFile) => `${item.recordId}\u0000${item.url}`;
  const results: BatchMatch[] = chosen.map(({ file, sha256 }) => {
    if (sha256 && savedHashes.has(sha256)) return { file, state: 'duplicate', candidates: [], note: `Already saved in Zoer as “${savedHashes.get(sha256)}”.` };
    const candidates = candidatesFor(file.name, missing);
    const mine = candidates.filter(item => item.reason === 'manual');
    const pick = candidates.length === 1 ? candidates[0] : mine.length === 1 ? mine[0] : undefined;
    if (pick) return { file, state: 'matched', target: pick, candidates, note: '' };
    if (candidates.length) return { file, state: 'ambiguous', candidates, note: `${candidates.length} missing files have this name. Choose the notice.` };
    return { file, state: 'unmatched', candidates: [], note: 'No missing BC Bid file has this name, so it is not added.' };
  });
  // Claim each attachment once. Equal bytes for separate attachments can still belong on both notices.
  for (const [index, result] of results.entries()) {
    if (result.state !== 'matched' || !result.target) continue;
    const other = claimed.get(key(result.target));
    if (!other) { claimed.set(key(result.target), chosen[index]); continue; }
    if (other.sha256 && other.sha256 === chosen[index].sha256) {
      result.state = 'repeat';
      result.note = `Identical to “${other.file.name}”. Only one copy will be added.`;
    } else {
      result.state = 'ambiguous';
      result.note = `“${other.file.name}” already matches this file. Choose where this one goes.`;
    }
    result.target = undefined;
  }
  return results;
}

/** Whether a chosen file plausibly is the listed file it is being added to (the single-file "Add" check). */
export const looksLike = (fileName: string, listed: ManualFile) => candidatesFor(fileName, [listed]).length === 1;
