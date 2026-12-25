/**
 * The one search rule for List, Table and (copied in Zoer's procurement-alert-query.ts) saved-search alerts: every
 * word must appear somewhere in the notice, in any order and any of these fields. "Quoted words" stay together.
 */
export const SEARCH_FIELDS = ['description', 'opportunityDescription', 'title', 'descriptionText', 'searchText', 'issuedBy', 'issuingOrganization', 'externalId', 'opportunityId', 'sourceKey', 'importKey', 'contractNumber', 'successfulSupplier', 'status', 'region'] as const;
/** Each word repeats the field list and the host allows 10,000 characters a query, so longer text (a pasted title) matches as one phrase. */
export const SEARCH_MAX_WORDS = 6;

export function searchWords(text: string): string[] {
  const whole = text.replace(/\s+/g, ' ').trim(), out: string[] = [];
  for (const [, quoted, bare] of whole.matchAll(/"([^"]+)"|(\S+)/g)) {
    const word = quoted === undefined ? bare!.replace(/^[,;"]+|[,;"]+$/g, '') : quoted.trim();
    if (word && !out.some(other => other.toLowerCase() === word.toLowerCase())) out.push(word);
  }
  return out.length > SEARCH_MAX_WORDS ? [whole.replace(/"/g, '')] : out;
}

const SEARCH_TEXT = SEARCH_FIELDS.map(key => `coalesce(json_extract(data,'$.${key}'),'')`).join("||' '||");
/** Over unaliased `records`; null when there is nothing to search. LIKE ignores ASCII case. */
export function searchSql(text: string | undefined): { sql: string; parameters: string[] } | null {
  const words = searchWords(text ?? '');
  return words.length ? { sql: words.map(() => `${SEARCH_TEXT} LIKE ? ESCAPE '\\'`).join(' AND '), parameters: words.map(word => `%${word.replace(/[\\%_]/g, '\\$&')}%`) } : null;
}
