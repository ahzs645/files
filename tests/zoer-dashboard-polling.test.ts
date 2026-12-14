// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ host: vi.fn(async (_method: string, _input?: any): Promise<any> => ({})) }));
vi.mock('../zoer/dashboard/bridge', () => ({
  host: (method: string, input?: unknown) => bridge.host(method, input),
  subscribeHost: () => () => {}, guardHost: () => {}, bindNativeHost: () => () => {},
}));

afterEach(() => { vi.useRealTimers(); vi.resetModules(); });

const stateReads = () => bridge.host.mock.calls.filter(([method]) => method === 'state').length;

it.each([
  ['missing', {}],
  ['null', { runs: null, artifacts: null }],
  ['not an array', { runs: 'pending', artifacts: {} }],
  ['an empty reply', undefined],
])('keeps polling when the host state runs array is %s', async (_label, reply) => {
  vi.useFakeTimers();
  bridge.host.mockReset();
  bridge.host.mockImplementation(async (method: string) => {
    if (method === 'state') return reply;
    throw new Error('stop after the state read');
  });
  // Importing the module starts the workspace: one state read, then a 2.5 s poll timer.
  await import('../zoer/dashboard/backend');
  await vi.advanceTimersByTimeAsync(0);
  expect(stateReads()).toBe(1);
  // No active runs: the timer refreshes every 30 s. A throwing tick would surface here.
  await vi.advanceTimersByTimeAsync(32500);
  expect(stateReads()).toBe(2);
  await vi.advanceTimersByTimeAsync(30000);
  expect(stateReads()).toBe(3);
});

it('recovers the active-run cadence once the host returns a valid runs array again', async () => {
  vi.useFakeTimers();
  bridge.host.mockReset();
  let reply: any = { runs: undefined };
  bridge.host.mockImplementation(async (method: string) => {
    if (method === 'state') return reply;
    throw new Error('stop after the state read');
  });
  await import('../zoer/dashboard/backend');
  await vi.advanceTimersByTimeAsync(0);
  reply = { runs: [{ id: 'run-1', status: 'running' }], artifacts: [] };
  await vi.advanceTimersByTimeAsync(32500);
  expect(stateReads()).toBe(2);
  // An active run polls every 10 s.
  await vi.advanceTimersByTimeAsync(12500);
  expect(stateReads()).toBe(3);
});
