// `qs` debug handle for the service-worker DevTools console (brave://extensions → "service
// worker"). Lets you poke the core before the UI exists. Output is redacted like logs.

import { createRun, transitionAll, type RunEvent } from '../core/fsm';
import { logBuffer, redactor, runs, settingsRepo, vault } from './services';

export const debugApi = {
  settings: () => settingsRepo.load(),
  vault: {
    status: () => vault.status(),
    create: (password: string, cvv?: string) => vault.create(password, cvv ? { cvv } : {}),
    unlock: (password: string) => vault.unlock(password),
    lock: () => vault.lock(),
    destroy: () => vault.destroy(),
    /** Only tells you whether a CVV is available, never the value. */
    hasCvv: async () => (await vault.get('cvv')) !== undefined,
  },
  logs: (n = 50) => logBuffer.toArray().slice(-n),
  runs: async () => ({ active: await runs.active(), recent: await runs.recent() }),
  /** Raw storage contents, redacted (the decrypted vault shows as [REDACTED]). */
  storage: async () =>
    redactor.value({
      local: await chrome.storage.local.get(null),
      session: await chrome.storage.session.get(null),
    }),
  /** Walks the state machine through a happy path and prints the transition history. */
  demoRun: () => {
    const now = Date.now();
    const run = createRun({
      id: 'demo',
      itemId: 'demo-item',
      shopId: 'zara',
      purpose: 'purchase',
      trigger: 'manual',
      policy: { dryRun: true, autoPlaceOrder: false },
      now,
      timeoutMs: 240_000,
    });
    const events: RunEvent[] = [
      { type: 'PAGE', kind: 'product' },
      { type: 'PRODUCT_OK', price: { amount: 799, currency: 'CZK' } },
      { type: 'SIZE_SELECTED', size: 'M' },
      { type: 'ADDED_TO_CART' },
      { type: 'PAGE', kind: 'cart' },
      { type: 'CHECKOUT_REQUESTED' },
      { type: 'PAGE', kind: 'checkout-delivery' },
      { type: 'STEP_DONE', step: 'delivery', status: 'done' },
      { type: 'CONTINUED' },
      { type: 'PAGE', kind: 'checkout-payment' },
      { type: 'STEP_DONE', step: 'payment', status: 'done' },
      { type: 'PAY_READY' },
      { type: 'STOPPED_AT_PAY', reason: 'dryRun' },
    ];
    const { run: end, errors } = transitionAll(run, events, now);
    // eslint-disable-next-line no-console -- debug helper meant for the console
    console.table(end.history.map((h) => ({ from: h.from, to: h.to, event: h.event })));
    return { finalState: end.state, errors };
  },
};
