import { createRun, type Run, type RunPolicy, type RunPurpose } from '../../src/core/fsm';

export const T0 = 1_700_000_000_000;

export function makeRun(
  over: { policy?: Partial<RunPolicy>; purpose?: RunPurpose; timeoutMs?: number } = {},
): Run {
  return createRun({
    id: 'run-1',
    itemId: 'item-1',
    shopId: 'fake',
    purpose: over.purpose ?? 'purchase',
    trigger: 'restock',
    policy: { dryRun: true, autoPlaceOrder: false, ...over.policy },
    now: T0,
    timeoutMs: over.timeoutMs ?? 240_000,
  });
}
