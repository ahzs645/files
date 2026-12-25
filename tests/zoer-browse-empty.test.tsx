// @vitest-environment jsdom
/** Nothing matched: the list says which status it searched and offers the same search over every status. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
const { sql } = vi.hoisted(() => ({ sql: vi.fn() }));
vi.mock('../zoer/dashboard/procurement/display', () => ({ sql }));
const { BrowseEmpty, emptyHeading } = await import('../zoer/dashboard/procurement/BrowseEmpty');

afterEach(cleanup);
const view = (props: Partial<Parameters<typeof BrowseEmpty>[0]> = {}) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
  <BrowseEmpty one="opportunity" many="opportunities" status="open" search="paving" filters={[]} hiddenLeftOut collection={false} anyStatus={{ countStatement: 'SELECT', countParameters: [] }} onAnyStatus={() => {}} {...props} />
</QueryClientProvider>);

describe('empty results', () => {
  it('names the status searched', () => {
    expect(emptyHeading('opportunity', 'opportunities', 'open', 'paving')).toBe('No open opportunity matches “paving”');
    expect(emptyHeading('award', 'awards', '', '')).toBe('No matching awards');
  });
  it('counts matches in any status and opens them', async () => {
    sql.mockResolvedValue([{ total: 14 }]);
    const onAnyStatus = vi.fn();
    view({ onAnyStatus });
    expect(screen.getByRole('heading').textContent).toBe('No open opportunity matches “paving”');
    fireEvent.click(await screen.findByRole('button', { name: 'Show 14 in any status' }));
    expect(onAnyStatus).toHaveBeenCalledOnce();
  });
  it('says so when no other status matches, and asks nothing when every status was searched', async () => {
    sql.mockClear(); sql.mockResolvedValue([{ total: 0 }]);
    view();
    await screen.findByText('No opportunity in any other status matches either.');
    expect(screen.queryByRole('button', { name: /any status/ })).toBeNull();
    cleanup(); sql.mockClear();
    view({ status: '', anyStatus: null });
    expect(sql).not.toHaveBeenCalled();
  });
});
