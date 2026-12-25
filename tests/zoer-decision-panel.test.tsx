// @vitest-environment jsdom
/** The decision at the top of a notice: opens in place, takes the keyboard, saves, and says what happened. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const { write, pursue, caps } = vi.hoisted(() => ({ write: vi.fn(), pursue: vi.fn(), caps: { writes: true, ai: true, collection: true } }));
vi.mock('../zoer/dashboard/review-workspace/actions', () => ({ REVIEW_KEY: ['review-workspace'], reviewWrite: write, useReviewInvalidate: () => async () => {} }));
vi.mock('../zoer/dashboard/procurement/state-client', () => ({ saveProcurementState: pursue }));
vi.mock('../zoer/dashboard/capabilities', () => ({ useCapabilities: () => caps, capabilities: () => caps }));
const { DecisionPanel } = await import('../zoer/dashboard/review-workspace/DecisionPanel');
const { useFocusTrap, useReturnFocus } = await import('../zoer/dashboard/ui/focus');
const { supersededText } = await import('../zoer/dashboard/procurement/AskAiVerdict');

const assessment = { id: 'as1', suggestedAction: 'investigate', createdAt: '2026-12-20T10:00:00Z', eligibility: 'unknown', criticalUnknowns: [], reasons: [], gates: [], freshness: 'current' } as any;
function Panel({ decisions = [] as any[], pursuit = null as any }) {
  const [open, setOpen] = useState(false);
  return <QueryClientProvider client={new QueryClient()}><DecisionPanel recordId="r1" sourceId="bc-bid" assessment={assessment} decisions={decisions} pursuit={pursuit} loading={false} open={open} onOpen={setOpen} onWhy={() => {}} /></QueryClientProvider>;
}
beforeEach(() => { write.mockReset().mockResolvedValue({}); pursue.mockReset().mockResolvedValue({ pursuits: [] }); caps.writes = true; });
afterEach(cleanup);

describe('decision panel', () => {
  it('shows the decision, the suggestion and the pursuit before any form', () => {
    render(<Panel />);
    const text = document.body.textContent!;
    expect(text).toContain('Not decided');
    expect(text).toMatch(/AI suggests .*Investigate/i);
    expect(text).toContain('Pursuit: Not in pursuits');
    expect(screen.queryByRole('radio')).toBeNull();
  });
  it('opens on the first choice, saves, closes, reports, and gives the keyboard back', async () => {
    render(<Panel pursuit={undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    expect(document.activeElement).toBe(screen.getAllByRole('radio')[0]);
    fireEvent.click(screen.getByRole('radio', { name: 'Monitor' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Waiting for the addendum' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    await screen.findByText('Decision recorded. Nothing was submitted.');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ op: 'decision.record', recordId: 'r1', assessmentId: 'as1', decision: 'monitor', note: 'Waiting for the addendum' }));
    expect(screen.queryByRole('radio')).toBeNull();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Record decision'));
  });
  it('stays open with the note when saving fails', async () => {
    write.mockRejectedValue(Error('Conflict: changed elsewhere'));
    render(<Panel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Monitor' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My reasons' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save decision' }));
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('My reasons');
  });
  it('Escape closes an empty form but never throws a note away', () => {
    render(<Panel />);
    fireEvent.click(screen.getByRole('button', { name: 'Record decision' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'half a thought' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.getByRole('textbox')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
  it('asks to reconfirm a decision the evidence has moved past, and offers nothing on a read-only copy', () => {
    const decision = { id: 'd1', decision: 'pursue', createdAt: '2026-12-01T00:00:00Z', actor: 'me', needsReconfirmation: true, assessmentId: 'as0' };
    render(<Panel decisions={[decision]} />);
    expect(screen.getByRole('button', { name: 'Reconfirm or change' })).toBeTruthy();
    cleanup(); caps.writes = false;
    render(<Panel decisions={[decision]} />);
    expect(screen.queryByRole('button', { name: /decision$|change$/i })).toBeNull();
    expect(document.body.textContent).toContain('Needs reconfirmation');
  });
});

describe('focus beside a list', () => {
  function Side({ trap }: { trap: boolean }) { const root = useRef<HTMLElement>(null), title = useRef<HTMLHeadingElement>(null); useReturnFocus(title); useFocusTrap(root, trap); return <aside ref={root}><h2 ref={title} tabIndex={-1}>Notice</h2><button>First</button><button>Last</button></aside>; }
  function Page({ trap = false }) { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(!open)}>Row</button>{open && <Side trap={trap} />}</>; }
  it('goes to the title and back to the row', async () => {
    render(<Page />);
    const row = screen.getByRole('button', { name: 'Row' });
    row.focus(); fireEvent.click(row);
    expect(document.activeElement).toBe(screen.getByRole('heading'));
    fireEvent.click(row);
    await waitFor(() => expect(document.activeElement).toBe(row));
  });
  it('keeps Tab inside while it covers the page', () => {
    vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as any);
    render(<Page trap />);
    fireEvent.click(screen.getByRole('button', { name: 'Row' }));
    const last = screen.getByRole('button', { name: 'Last' });
    last.focus(); fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
    vi.restoreAllMocks();
  });
});

it('an earlier Ask AI answer points to the assessment that outranks it', () => {
  expect(supersededText('2026-12-01T00:00:00Z', assessment)).toMatch(/^A newer AI suggestion above says “Investigate”/i);
  expect(supersededText('2026-12-24T00:00:00Z', assessment)).toContain('this answer doesn’t');
  expect(supersededText('2026-12-01T00:00:00Z', null)).toBe('');
});
