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
/** Lowercase, no extension, no browser " (1)" copy suffix, runs of spaces/underscores/dashes as one space. */
export function normalName(name: string) {
  // Characters a file system refuses (Chrome saves them as "_") count as spaces.
  return name.trim().replace(EXTENSION, '').replace(/\s*\(\d{1,3}\)$/, '').normalize('NFKC').toLowerCase()
    .replace(/[\\/:*?"<>|]/g, ' ').replace(/[\s_]+/g, ' ').replace(/\s*-\s*/g, ' - ').trim();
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

/** Candidates for one downloaded file among the missing files. Pure. */
export function candidatesFor(fileName: string, missing: readonly ManualFile[]) {
  const name = normalName(fileName), extension = extensionOf(fileName);
  return missing.filter(item => {
    const listed = extensionOf(item.name);
    if (extension && listed && extension !== listed) return false;
    return listedNames(item.name).includes(name);
  });
}

/**
 * Pure: what to do with each chosen file. `savedHashes` maps a SHA-256 already saved in Zoer to that file's name,
 * so the same bytes are never added twice; two chosen files with the same bytes upload once.
 */
export function matchBatch(chosen: readonly Chosen[], missing: readonly ManualFile[], savedHashes: ReadonlyMap<string, string> = new Map()): BatchMatch[] {
  const seenHashes = new Set<string>(), claimed = new Map<string, File>();
  const key = (item: ManualFile) => `${item.recordId}\u0000${item.url}`;
  const results: BatchMatch[] = chosen.map(({ file, sha256 }) => {
    if (sha256 && savedHashes.has(sha256)) return { file, state: 'duplicate', candidates: [], note: `Already saved in Zoer as “${savedHashes.get(sha256)}”.` };
    if (sha256 && seenHashes.has(sha256)) return { file, state: 'repeat', candidates: [], note: 'The same file is chosen twice; it is added once.' };
    if (sha256) seenHashes.add(sha256);
    const candidates = candidatesFor(file.name, missing);
    const mine = candidates.filter(item => item.reason === 'manual');
    const pick = candidates.length === 1 ? candidates[0] : mine.length === 1 ? mine[0] : undefined;
    if (pick) return { file, state: 'matched', target: pick, candidates, note: '' };
    if (candidates.length) return { file, state: 'ambiguous', candidates, note: `${candidates.length} missing files have this name. Choose the notice.` };
    return { file, state: 'unmatched', candidates: [], note: 'No missing BC Bid file has this name, so it is not added.' };
  });
  // One missing file takes one upload: a second file aimed at the same target waits for the person to choose.
  for (const result of results) {
    if (result.state !== 'matched' || !result.target) continue;
    const other = claimed.get(key(result.target));
    if (other) { result.state = 'ambiguous'; result.note = `“${other.name}” already matches this file. Choose where this one goes.`; result.target = undefined; }
    else claimed.set(key(result.target), result.file);
  }
  return results;
}

/** Whether a chosen file plausibly is the listed file it is being added to (the single-file "Add" check). */
export const looksLike = (fileName: string, listed: ManualFile) => candidatesFor(fileName, [listed]).length === 1;
