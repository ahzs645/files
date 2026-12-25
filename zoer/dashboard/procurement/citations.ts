/** The saved document a quote came from: evidence runs record `version.documentId`; categorizing reviews name it in `sourceId` as `<documentId>:<chunk>:review`. */
export function citedDocumentId(citation: { sourceId?: unknown; version?: { documentId?: unknown } }, docNames: Record<string, string>): string | undefined {
  if (typeof citation.version?.documentId === 'string' && citation.version.documentId) return citation.version.documentId;
  const id = typeof citation.sourceId === 'string' ? citation.sourceId.split(':')[0] : '';
  return id && id in docNames ? id : undefined;
}
