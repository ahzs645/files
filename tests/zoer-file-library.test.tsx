// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ host: vi.fn(async (_method: string, _input?: any): Promise<any> => ({})) }));
vi.mock('../zoer/dashboard/bridge', () => ({
  host: (method: string, input?: unknown) => bridge.host(method, input),
  subscribeHost: () => () => {}, guardHost: () => {}, bindNativeHost: () => () => {},
}));

import { FileLibrary } from '../zoer/dashboard/FileLibrary';
import { PENDING_EXTRACTION } from '../zoer/dashboard/document-processing';
import { fileKind, fileTypeSql, matchesFileType } from '../zoer/dashboard/file-library';
import { navigatePlugin } from '../zoer/dashboard/navigation';

const view = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const statements: string[] = [];
const rows = [
  { id: 'pending', record_id: 'opportunity:1', name: 'Pending.pdf', status: 'downloaded', bytes: 10, chars: null, error: PENDING_EXTRACTION, title: 'Road repair' },
  { id: 'scan', record_id: 'opportunity:1', name: 'Scan.pdf', status: 'downloaded', bytes: 10, chars: 0, error: 'No text layer; OCR found nothing', title: 'Road repair' },
  { id: 'sheet', record_id: 'opportunity:2', name: 'Prices.xlsx', status: 'downloaded', bytes: 10, chars: 40, error: null, title: 'Bridge paint' },
];
beforeEach(() => {
  bridge.host.mockReset(); statements.length = 0; navigatePlugin('/files');
  bridge.host.mockImplementation(async (method: string, input?: any) => {
    if (method !== 'catalog.query') return {};
    statements.push(String(input.statement));
    return { rows: String(input.statement).startsWith('SELECT count(*)') ? [{ total: rows.length }] : rows };
  });
});
afterEach(cleanup);
const files = () => view(<FileLibrary onDetails={() => {}} downloadRunning={false} processingRunning={false} fileTransferControls />);
const row = (name: string) => screen.getByText(name).closest('article')!;
const buttons = (name: string) => Array.from(row(name).querySelectorAll('button')).map(item => item.textContent);

describe('Files library', () => {
  it('a file whose text is still pending offers Extract text; a read file offers Re-extract', async () => {
    navigatePlugin('/files?group=none');
    files();
    await screen.findByText('Pending.pdf');
    expect(buttons('Pending.pdf')).toEqual(['Open', 'Extract text']);
    expect(buttons('Scan.pdf')).toEqual(['Open', 'Re-extract']);
  });
  it('groups by opportunity by default, with one Open per heading, and keeps the files together in SQL', async () => {
    files();
    await screen.findByText('Pending.pdf');
    expect((screen.getByLabelText('Group by opportunity') as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(document.querySelectorAll('.fl-group')).toHaveLength(2));
    const headings = Array.from(document.querySelectorAll('.fl-group')).map(item => item.textContent);
    expect(headings[0]).toContain('Road repair'); expect(headings[0]).toContain('2 files');
    expect(buttons('Pending.pdf')).toEqual(['Extract text']);   // Open sits on the heading
    expect(statements.some(statement => statement.includes('ORDER BY coalesce((SELECT max(x.updated_at) FROM documents x WHERE x.record_id=d.record_id),\'\') DESC,d.record_id'))).toBe(true);
    // Unticked, the list is flat again and stays flat (group=none).
    fireEvent.click(screen.getByLabelText('Group by opportunity'));
    await waitFor(() => expect(document.querySelectorAll('.fl-group')).toHaveLength(0));
    expect(buttons('Pending.pdf')).toEqual(['Open', 'Extract text']);
  });
  it('a search lists matching files flat unless grouping is ticked', async () => {
    navigatePlugin('/files?search=Pending');
    files();
    await screen.findByText('Pending.pdf');
    expect((screen.getByLabelText('Group by opportunity') as HTMLInputElement).checked).toBe(false);
  });
  it('the file-type filter narrows the list and its count in SQL', async () => {
    navigatePlugin('/files?fileType=excel');
    files();
    await screen.findByText('Prices.xlsx');
    expect(statements.filter(statement => statement.includes("LIKE '%.xlsx'"))).toHaveLength(2);   // list and count
    expect(screen.getByText(/3 saved files · Excel and CSV/)).toBeTruthy();
  });
});

describe('file types', () => {
  it('reads the extension, then the media type; Other is what no named type claims', () => {
    expect(fileKind('Spec.PDF')).toBe('pdf');
    expect(fileKind('Form.docx')).toBe('word');
    expect(fileKind('Prices.csv')).toBe('excel');
    expect(fileKind('download', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('excel');
    expect(fileKind('photo', 'image/jpeg')).toBe('image');
    expect(fileKind('Drawings.zip')).toBe('zip');
    expect(fileKind('Site.dwg')).toBe('other');
    expect(matchesFileType('all', 'x.dwg')).toBe(true);
    expect(fileTypeSql('all')).toBe('');
    expect(fileTypeSql('other')).toMatch(/^CASE WHEN .* THEN 0 ELSE 1 END=1$/);
  });
});
