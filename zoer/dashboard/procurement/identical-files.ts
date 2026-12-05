/** One entry per distinct saved file: BC Bid often lists the same bytes twice (a form package repeating a spec, an appendix under two names). */

export interface ListedFile { id: string; name: string; status?: string; sha256?: string | null }

export interface IdenticalFiles<T extends ListedFile> {
  /** The files to list: each distinct saved file once (the first listed), plus every file without saved bytes. */
  shown: T[];
  /** For a shown file, the other names the same bytes are listed under. */
  alsoListedAs: Map<string, string[]>;
  /** Any listed file's id → the id of the shown file with the same bytes (itself when shown). */
  shownFor: Map<string, string>;
}

export function groupIdenticalFiles<T extends ListedFile>(documents: readonly T[]): IdenticalFiles<T> {
  const shown: T[] = [], alsoListedAs = new Map<string, string[]>(), shownFor = new Map<string, string>(), bySha = new Map<string, T>();
  for (const doc of documents) {
    const sha = doc.status === 'downloaded' && doc.sha256 ? doc.sha256 : null;
    const first = sha ? bySha.get(sha) : undefined;
    if (first) {
      shownFor.set(doc.id, first.id);
      if (doc.name !== first.name && !alsoListedAs.get(first.id)!.includes(doc.name)) alsoListedAs.get(first.id)!.push(doc.name);
      continue;
    }
    if (sha) bySha.set(sha, doc);
    shown.push(doc); shownFor.set(doc.id, doc.id); alsoListedAs.set(doc.id, []);
  }
  return { shown, alsoListedAs, shownFor };
}
