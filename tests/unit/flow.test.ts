import { describe, expect, it } from 'vitest';
import {
  decideNext,
  MAX_ATTEMPTS,
  stopReason,
  withAttempt,
  type FlowContext,
} from '../../src/core/flow';
import type { Run } from '../../src/core/fsm';
import { FAKE_REF } from '../helpers/fake-shop';
import { makeRun, T0 } from '../helpers/runs';

const ctx = (over: Partial<FlowContext> = {}): FlowContext => ({
  page: 'product',
  productUrl: 'https://shop.test/product/1',
  product: FAKE_REF,
  cartUrl: 'https://shop.test/cart',
  sizes: ['M', 'L'],
  quantity: 1,
  checkout: { delivery: { method: 'home' }, useCvv: false },
  ...over,
});
const at = (state: Run['state'], over: Partial<Run> = {}): Run => ({
  ...makeRun(),
  state,
  ...over,
});

describe('stopReason (the place-order guard)', () => {
  const CLEAN = { verified: true, otherLines: 0 };
  const ready = (policy: Run['policy'], extra: Partial<Run> = {}) =>
    at('READY_TO_PAY', { policy, cart: CLEAN, ...extra });

  it('health checks never place orders, whatever the toggles say', () => {
    expect(
      stopReason({ ...ready({ dryRun: false, autoPlaceOrder: true }), purpose: 'healthCheck' }),
    ).toBe('healthCheck');
  });
  it('dry run never places orders', () => {
    expect(stopReason(ready({ dryRun: true, autoPlaceOrder: true }))).toBe('dryRun');
  });
  it('auto-place off stops at pay', () => {
    expect(stopReason(ready({ dryRun: false, autoPlaceOrder: false }))).toBe('autoPlaceOff');
  });
  it('max price set but price unknown or too high → stop', () => {
    const p = { dryRun: false, autoPlaceOrder: true, maxPrice: 500 };
    expect(stopReason(ready(p))).toBe('priceUnverified');
    expect(stopReason(ready(p, { price: { amount: 501, currency: 'CZK' } }))).toBe(
      'priceUnverified',
    );
    expect(stopReason(ready(p, { price: { amount: 499, currency: 'CZK' } }))).toBeNull();
  });
  it('only dryRun off + autoPlace on allows clicking', () => {
    expect(stopReason(ready({ dryRun: false, autoPlaceOrder: true }))).toBeNull();
  });
  it('auto-place needs a verified cart that holds only our item, in the wanted quantity', () => {
    const p = { dryRun: false, autoPlaceOrder: true };
    expect(stopReason(ready(p, { cart: undefined }))).toBe('cartUnverified');
    expect(stopReason(ready(p, { cart: { verified: false, otherLines: 0 } }))).toBe(
      'cartUnverified',
    );
    expect(stopReason(ready(p, { cart: { verified: true, otherLines: 1 } }))).toBe('cartNotClean');
    expect(stopReason(ready(p, { quantity: { requested: 1, actual: 2 } }))).toBe('cartNotClean');
    // Shop limited the quantity: fine, continue with what it allowed.
    expect(stopReason(ready(p, { quantity: { requested: 3, actual: 2 } }))).toBeNull();
  });
});

describe('decideNext', () => {
  it('runs the product step on the product page, navigates there otherwise', () => {
    const d = decideNext(at('ON_PRODUCT'), ctx(), T0);
    expect(d).toMatchObject({ action: 'execute', command: { type: 'product', sizes: ['M', 'L'] } });
    expect(decideNext(at('IN_STOCK'), ctx({ page: 'unknown' }), T0)).toMatchObject({
      action: 'navigate',
      url: 'https://shop.test/product/1',
    });
  });

  it('after adding to cart on the product page, navigates to the cart', () => {
    expect(decideNext(at('IN_CART'), ctx(), T0)).toMatchObject({
      action: 'navigate',
      url: 'https://shop.test/cart',
    });
  });

  it('on checkout pages, passes already-done sub-tasks', () => {
    const d = decideNext(
      at('CHECKOUT', { checkout: { address: 'done' } }),
      ctx({ page: 'checkout-delivery' }),
      T0,
    );
    expect(d).toMatchObject({
      action: 'execute',
      command: { type: 'checkout', done: { address: 'done' } },
    });
  });

  it('READY_TO_PAY: stopAtPay by default, placeOrder only when allowed', () => {
    const page = ctx({ page: 'checkout-review' });
    expect(decideNext(at('READY_TO_PAY'), page, T0)).toMatchObject({
      command: { type: 'stopAtPay', reason: 'dryRun' },
    });
    const allowed = at('READY_TO_PAY', {
      policy: { dryRun: false, autoPlaceOrder: true },
      cart: { verified: true, otherLines: 0 },
    });
    expect(decideNext(allowed, page, T0)).toMatchObject({ command: { type: 'placeOrder' } });
  });

  it('checkout command on the summary page is marked final', () => {
    const run = at('CHECKOUT');
    expect(decideNext(run, ctx({ page: 'checkout-review' }), T0)).toMatchObject({
      command: { type: 'checkout', final: true },
    });
    expect(decideNext(run, ctx({ page: 'checkout' }), T0)).toMatchObject({
      command: { type: 'checkout', final: false },
    });
  });

  it('fails on login page and on timeout', () => {
    expect(decideNext(at('IN_CART'), ctx({ page: 'login' }), T0)).toMatchObject({
      action: 'fail',
      code: 'NOT_LOGGED_IN',
    });
    const r = at('ON_PRODUCT');
    expect(decideNext(r, ctx(), r.deadlineAt + 1)).toMatchObject({
      action: 'fail',
      code: 'TIMEOUT',
    });
  });

  it('fails as STUCK after MAX_ATTEMPTS on the same state/page', () => {
    let r = at('ON_PRODUCT');
    for (let i = 0; i < MAX_ATTEMPTS; i++) r = withAttempt(r, 'ON_PRODUCT@product');
    expect(decideNext(r, ctx(), T0)).toMatchObject({ action: 'fail', code: 'STUCK' });
  });

  it('waits while parked at pay or waiting for 3-D Secure', () => {
    expect(decideNext(at('STOPPED_AT_PAY'), ctx({ page: 'checkout-review' }), T0).action).toBe(
      'wait',
    );
    expect(decideNext(at('ORDER_SUBMITTED'), ctx({ page: 'unknown' }), T0).action).toBe('wait');
  });
});
