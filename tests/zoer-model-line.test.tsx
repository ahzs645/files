// @vitest-environment jsdom
/** The one-line model picker: names the last-used model while it is checked, and asks when it is gone. */
import { act, cleanup, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const picker = vi.hoisted(() => ({ report: null as null | ((choice: any) => void) }));
vi.mock('../zoer/dashboard/bridge', () => ({ host: async () => ({ models: [], activeModelProfileId: null }) }));
vi.mock('../zoer/dashboard/review-workspace/review-model-memory', () => ({ rememberedReviewModel: () => ({ computerId: 'pc-1', modelProfileId: 'codex:pc-1', cliSelection: { cliModel: 'gpt-5' } }) }));
vi.mock('@zoer/plugin-ui/analysis', () => ({ ReviewModelSelector: ({ onChange }: any) => { picker.report = onChange; return null; } }));
const { ModelLine } = await import('../zoer/dashboard/ai/ModelPicker');

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });
const show = () => render(<QueryClientProvider client={new QueryClient()}><ModelLine onChange={() => {}} /></QueryClientProvider>).container.querySelector('details')!;

it('does not wait forever for a model that is gone', () => {
  const line = show();
  expect(line.textContent).toContain('Model: checking Codex CLI · gpt-5…');
  expect(line.open).toBe(false);
  act(() => { vi.advanceTimersByTime(8_000); });
  expect(line.open).toBe(true);
  expect(line.textContent).toContain('Codex CLI · gpt-5, used last time, is not available now. Choose another.');
  act(() => picker.report!({ modelProfileId: 'claude:pc-2', computerId: 'pc-2' }));
  expect(line.textContent).toContain('Model: Claude CLI');
  expect(line.textContent).not.toContain('not available');
});
it('stays folded when the model answers in time', () => {
  const line = show();
  act(() => picker.report!({ modelProfileId: 'codex:pc-1', computerId: 'pc-1', cliSelection: { cliModel: 'gpt-5' } }));
  act(() => { vi.advanceTimersByTime(20_000); });
  expect(line.open).toBe(false);
  expect(line.textContent).toBe('Model: Codex CLI · gpt-5');
});
