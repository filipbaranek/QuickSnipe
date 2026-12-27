// End-to-end simulation of the shop-agnostic core: FSM + flow engine + step executor +
// orchestrator, driven against FakeShop the way the background will drive a real tab.

import { describe, expect, it, vi } from 'vitest';
import type { FlowContext } from '../../src/core/flow';
import type { Run } from '../../src/core/fsm';
import { NavigatedAwayError } from '../../src/core/errors';
import { onPageReady, type OrchestratorIO, type PageOutcome } from '../../src/core/orchestrator';
import { executeStep } from '../../src/core/steps';
import { FAKE_REF, FakeShop } from '../helpers/fake-shop';
import { makeRun, T0 } from '../helpers/runs';

const CTX: Omit<FlowContext, 'page'> = {
  productUrl: 'https://shop.test/product/1',
  product: FAKE_REF,
  cartUrl: 'https://shop.test/cart',
  sizes: ['S', 'M'],
  quantity: 1,
  checkout: { delivery: { method: 'home' }, useCvv: true },
};

/** Plays the role of the background + browser: every navigation produces a new page report. */
async function simulate(shop: FakeShop, run: Run, ctx = CTX, maxPages = 30) {
  const persisted: Run[] = [];
  const highlight = vi.fn();
  const io: OrchestratorIO = {
    now: () => T0 + 1000,
    execute: (cmd) =>
      executeStep(shop.driver, cmd, { getCvv: () => Promise.resolve('123'), highlight }),
    navigate: (url) => {
      shop.goto(url);
      return Promise.resolve();
    },
    persist: (r) => {
      persisted.push(r);
      return Promise.resolve();
    },
  };
  let outcome: PageOutcome = { status: 'navigating', run };
  for (let i = 0; i < maxPages && outcome.status === 'navigating'; i++) {
    outcome = await onPageReady(outcome.run, shop.page, ctx, io);
  }
  return { outcome, persisted, highlight };
}

describe('orchestrator simulation', () => {
  it('dry run: goes through the whole checkout and stops at pay', async () => {
    const shop = new FakeShop();
    const { outcome, highlight } = await simulate(shop, makeRun());
    expect(outcome.status).toBe('waiting');
    expect(outcome.run.state).toBe('STOPPED_AT_PAY');
    expect(outcome.run.stopReason).toBe('dryRun');
    expect(outcome.run.size).toBe('M'); // S sold out
    expect(outcome.run.checkout).toEqual({ address: 'done', delivery: 'done', payment: 'done' });
    expect(highlight).toHaveBeenCalledOnce();
    expect(shop.orderPlaced).toBe(false);
    expect(shop.calls).toEqual([
      'getProductInfo',
      'getSizes',
      'selectSize M',
      'addToCart',
      'goto https://shop.test/cart',
      'readCart',
      'goToCheckout',
      'address',
      'continue from checkout-address',
      'delivery',
      'continue from checkout-delivery',
      'payment',
      'continue from checkout-payment',
    ]);
  });

  it('auto-place ON and dry run OFF: places the order and ends in ORDER_PLACED', async () => {
    const shop = new FakeShop();
    const { outcome } = await simulate(
      shop,
      makeRun({ policy: { dryRun: false, autoPlaceOrder: true } }),
    );
    expect(shop.orderPlaced).toBe(true);
    expect(outcome.run.state).toBe('ORDER_PLACED');
    expect(outcome.run.cart).toEqual({ verified: true, otherLines: 0 });
  });

  it('auto-place ON but other items in the cart: stops at pay (cartNotClean)', async () => {
    const shop = new FakeShop();
    shop.cart = [{ ref: { productId: '999' }, size: 'L', quantity: 1 }];
    const { outcome, highlight } = await simulate(
      shop,
      makeRun({ policy: { dryRun: false, autoPlaceOrder: true } }),
    );
    expect(shop.orderPlaced).toBe(false);
    expect(outcome.run.state).toBe('STOPPED_AT_PAY');
    expect(outcome.run.stopReason).toBe('cartNotClean');
    expect(highlight).toHaveBeenCalledOnce();
  });

  it('auto-place ON but the cart is unreadable: stops at pay (cartUnverified)', async () => {
    const shop = new FakeShop({ cartReadable: false });
    const { outcome } = await simulate(
      shop,
      makeRun({ policy: { dryRun: false, autoPlaceOrder: true } }),
    );
    expect(shop.orderPlaced).toBe(false);
    expect(outcome.run.stopReason).toBe('cartUnverified');
  });

  it('a leftover piece from an earlier dry run is reduced back to the wanted quantity', async () => {
    const shop = new FakeShop();
    shop.cart = [{ ref: FAKE_REF, size: 'M', quantity: 1 }];
    const { outcome } = await simulate(
      shop,
      makeRun({ policy: { dryRun: false, autoPlaceOrder: true } }),
    );
    expect(shop.calls).toContain('setQuantity 1');
    expect(outcome.run.quantity).toEqual({ requested: 1, actual: 1 });
    expect(outcome.run.state).toBe('ORDER_PLACED');
  });

  it('health check never places an order even with auto-place ON', async () => {
    const shop = new FakeShop();
    const run = makeRun({
      purpose: 'healthCheck',
      policy: { dryRun: false, autoPlaceOrder: true },
    });
    const { outcome } = await simulate(shop, run);
    expect(outcome.run.state).toBe('STOPPED_AT_PAY');
    expect(outcome.run.stopReason).toBe('healthCheck');
    expect(shop.orderPlaced).toBe(false);
  });

  it('logged out → FAILED(NOT_LOGGED_IN)', async () => {
    const { outcome } = await simulate(new FakeShop({ loggedIn: false }), makeRun());
    expect(outcome.run.state).toBe('FAILED');
    expect(outcome.run.failure?.code).toBe('NOT_LOGGED_IN');
  });

  it('broken "continue" button → FAILED(STUCK) instead of looping forever', async () => {
    const { outcome } = await simulate(new FakeShop({ continueBroken: true }), makeRun());
    expect(outcome.run.state).toBe('FAILED');
    expect(outcome.run.failure?.code).toBe('STUCK');
  });

  it('content script unreachable → FAILED(TAB_CLOSED)', async () => {
    const io: OrchestratorIO = {
      now: () => T0,
      execute: () => Promise.reject(new Error('Receiving end does not exist')),
      navigate: () => Promise.resolve(),
      persist: () => Promise.resolve(),
    };
    const out = await onPageReady(makeRun(), 'product', CTX, io);
    expect(out.run.failure?.code).toBe('TAB_CLOSED');
  });

  it('lost reply after a navigating step: run continues on the next page', async () => {
    const shop = new FakeShop();
    shop.page = 'cart';
    const run = { ...makeRun(), state: 'IN_CART' as const, size: 'M' };
    const io: OrchestratorIO = {
      now: () => T0,
      execute: async (cmd) => {
        await executeStep(shop.driver, cmd, {
          getCvv: () => Promise.resolve(null),
          highlight: vi.fn(),
        });
        throw new NavigatedAwayError('message port closed'); // page unloaded before replying
      },
      navigate: () => Promise.resolve(),
      persist: () => Promise.resolve(),
    };
    const out = await onPageReady(run, 'cart', CTX, io);
    expect(out.status).toBe('navigating');
    expect(out.run.state).toBe('IN_CART'); // no events were received…
    const next = await onPageReady(out.run, 'checkout-address', CTX, io);
    expect(next.run.state).toBe('CHECKOUT'); // …but the next page report moves it on
  });

  it('pay is clicked at most once, even if its reply is lost', async () => {
    const shop = new FakeShop();
    shop.page = 'checkout-review';
    let clicks = 0;
    const io: OrchestratorIO = {
      now: () => T0,
      execute: (cmd) => {
        if (cmd.type === 'placeOrder') clicks++;
        return Promise.reject(new NavigatedAwayError('port closed'));
      },
      navigate: () => Promise.resolve(),
      persist: () => Promise.resolve(),
    };
    const ready = {
      ...makeRun({ policy: { dryRun: false, autoPlaceOrder: true } }),
      state: 'READY_TO_PAY' as const,
      cart: { verified: true, otherLines: 0 },
    };
    const out = await onPageReady(ready, 'checkout-review', CTX, io);
    expect(out.run.state).toBe('ORDER_SUBMITTED'); // assumed clicked
    // Same page reported again (e.g. 3-D Secure overlay): never clicks again.
    const again = await onPageReady(
      { ...out.run, state: 'READY_TO_PAY' },
      'checkout-review',
      CTX,
      io,
    );
    expect(again.status).toBe('waiting');
    expect(clicks).toBe(1);
  });

  it('persists after every change (so a worker restart can resume)', async () => {
    const { persisted } = await simulate(new FakeShop(), makeRun());
    const states = persisted.map((r) => r.state);
    expect(states).toContain('IN_CART');
    expect(states).toContain('CHECKOUT');
    expect(states.at(-1)).toBe('STOPPED_AT_PAY');
  });
});
