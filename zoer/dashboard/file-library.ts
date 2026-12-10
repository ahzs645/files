/**
 * Opportunities › Files: the file-type filter, as SQL for the saved list (documents aliased `d`) and as a function for
 * the failed list, which is filtered in the page. A type is read from the file name's extension, then the stored media
 * type; "Other" is everything the named types do not claim.
 */
export type FileType = 'all' | 'pdf' | 'word' | 'excel' | 'image' | 'zip' | 'other';
export const FILE_TYPES: [FileType, string][] = [['all', 'All types'], ['pdf', 'PDF'], ['word', 'Word'], ['excel', 'Excel and CSV'], ['image', 'Images'], ['zip', 'ZIP'], ['other', 'Other']];
const NAMED: Exclude<FileType, 'all' | 'other'>[] = ['pdf', 'word', 'excel', 'image', 'zip'];
const RULES: Record<Exclude<FileType, 'all' | 'other'>, { extensions: string[]; media: string[] }> = {
  pdf: { extensions: ['pdf'], media: ['application/pdf'] },
  word: { extensions: ['doc', 'docx', 'rtf', 'odt'], media: ['%wordprocessing%', 'application/msword', '%rtf%'] },
  excel: { extensions: ['xls', 'xlsx', 'xlsm', 'csv', 'ods'], media: ['%spreadsheet%', '%excel%', 'text/csv'] },
  image: { extensions: ['png', 'jpg', 'jpeg', 'gif', 'tif', 'tiff', 'bmp', 'webp', 'heic'], media: ['image/%'] },
  zip: { extensions: ['zip'], media: ['%zip%'] },
};
export const isFileType = (value: unknown): value is FileType => FILE_TYPES.some(([id]) => id === value);

const ruleSql = (type: keyof typeof RULES, alias: string) => {
  const { extensions, media } = RULES[type];
  return [...extensions.map(ext => `lower(${alias}.name) LIKE '%.${ext}'`), ...media.map(pattern => `lower(coalesce(${alias}.media_type,'')) LIKE '${pattern}'`)].join(' OR ');
};
/** One CASE condition (safe beside the list's AND/OR search clause), or '' for all types. No parameters. */
export function fileTypeSql(type: FileType, alias = 'd'): string {
  if (type === 'all') return '';
  if (type === 'other') return `CASE WHEN ${NAMED.map(named => ruleSql(named, alias)).join(' OR ')} THEN 0 ELSE 1 END=1`;
  return `CASE WHEN ${ruleSql(type, alias)} THEN 1 ELSE 0 END=1`;
}

const like = (value: string, pattern: string) => new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/%/g, '.*')}$`).test(value);
/** The same rule in the page, for rows already read (the failed list). */
export function fileKind(name: unknown, mediaType?: unknown): Exclude<FileType, 'all'> {
  const file = String(name ?? '').toLowerCase(), media = String(mediaType ?? '').toLowerCase();
  return NAMED.find(type => RULES[type].extensions.some(ext => file.endsWith(`.${ext}`)) || RULES[type].media.some(pattern => like(media, pattern))) ?? 'other';
}
export const matchesFileType = (type: FileType, name: unknown, mediaType?: unknown) => type === 'all' || fileKind(name, mediaType) === type;
