import { describe, expect, it, vi } from 'vitest';
import { executeStep, type StepDeps } from '../../src/core/steps';
import { FakeShop, PAY_BUTTON } from '../helpers/fake-shop';

const deps = (over: Partial<StepDeps> = {}): StepDeps => ({
  getCvv: () => Promise.resolve('123'),
  highlight: vi.fn(),
  ...over,
});

describe('executeStep', () => {
  it('product: picks the first available size from the list and adds to cart', async () => {
    const shop = new FakeShop();
    const r = await executeStep(shop.driver, { type: 'product', sizes: ['S', 'M', 'L'] }, deps());
    expect(r.events.map((e) => e.type)).toEqual(['PRODUCT_OK', 'SIZE_SELECTED', 'ADDED_TO_CART']);
    expect(shop.selectedSize).toBe('M'); // S is sold out → first fallback
    expect(shop.cart).toEqual([{ size: 'M', quantity: 1 }]);
  });

  it('product: no wanted size available → FAIL with what was available', async () => {
    const shop = new FakeShop();
    const r = await executeStep(shop.driver, { type: 'product', sizes: ['XS', 'S'] }, deps());
    expect(r.events.at(-1)).toMatchObject({ type: 'FAIL', code: 'NO_SIZE_AVAILABLE' });
    expect(JSON.stringify(r.events.at(-1))).toContain('available [M, L]');
    expect(shop.calls).not.toContain('addToCart');
  });

  it('product: price guard', async () => {
    const high = await executeStep(
      new FakeShop().driver,
      { type: 'product', sizes: ['M'], maxPrice: 500 },
      deps(),
    );
    expect(high.events).toEqual([expect.objectContaining({ code: 'PRICE_TOO_HIGH' })]);

    const unknown = await executeStep(
      new FakeShop({ price: undefined }).driver,
      { type: 'product', sizes: ['M'], maxPrice: 500 },
      deps(),
    );
    expect(unknown.events).toEqual([expect.objectContaining({ code: 'PRICE_UNKNOWN' })]);
  });

  it('driver errors become FAIL events instead of exceptions', async () => {
    const shop = new FakeShop();
    shop.driver.getSizes = () => Promise.reject(new Error('boom'));
    const r = await executeStep(shop.driver, { type: 'product', sizes: ['M'] }, deps());
    expect(r.events.at(-1)).toMatchObject({ type: 'FAIL', code: 'INTERNAL', reason: 'boom' });
  });

  it('cart: reports the quantity the shop accepted', async () => {
    const shop = new FakeShop({ maxQuantity: 2 });
    shop.cart = [{ size: 'M', quantity: 1 }];
    shop.page = 'cart';
    const r = await executeStep(shop.driver, { type: 'cart', size: 'M', quantity: 5 }, deps());
    expect(r.events[0]).toEqual({ type: 'QUANTITY_SET', requested: 5, actual: 2 });
    expect(r.expectNavigation).toBe(true);
  });

  it('checkout: does applicable tasks, continues, then reports PAY_READY on the last page', async () => {
    const shop = new FakeShop();
    shop.page = 'checkout-address';
    const cmd = {
      type: 'checkout' as const,
      done: {},
      delivery: { method: 'home' as const },
      useCvv: false,
    };
    const r1 = await executeStep(shop.driver, cmd, deps());
    expect(r1.events).toEqual([
      { type: 'STEP_DONE', step: 'address', status: 'done', detail: undefined },
      { type: 'CONTINUED' },
    ]);
    expect(shop.page).toBe('checkout-delivery');

    shop.page = 'checkout-review';
    const r2 = await executeStep(shop.driver, cmd, deps());
    expect(r2.events).toEqual([{ type: 'PAY_READY' }]);
  });

  it('checkout: CVV only comes from the vault when enabled', async () => {
    const shop = new FakeShop({ cvvRequired: true });
    shop.page = 'checkout-payment';
    const base = {
      type: 'checkout' as const,
      done: { payment: 'done' as const },
      delivery: { method: 'home' as const },
    };

    const off = await executeStep(shop.driver, { ...base, useCvv: false }, deps());
    expect(off.events.at(-1)).toMatchObject({ type: 'FAIL', code: 'STEP_FAILED' });

    const getCvv = vi.fn(() => Promise.resolve('123'));
    const on = await executeStep(shop.driver, { ...base, useCvv: true }, deps({ getCvv }));
    expect(getCvv).toHaveBeenCalledOnce();
    expect(on.events[0]).toMatchObject({ type: 'STEP_DONE', step: 'cvv' });
  });

  it('stopAtPay highlights the button and never clicks it', async () => {
    const shop = new FakeShop();
    shop.page = 'checkout-review';
    const highlight = vi.fn();
    const r = await executeStep(
      shop.driver,
      { type: 'stopAtPay', reason: 'dryRun' },
      deps({ highlight }),
    );
    expect(highlight).toHaveBeenCalledWith(PAY_BUTTON);
    expect(r.events).toEqual([{ type: 'STOPPED_AT_PAY', reason: 'dryRun' }]);
    expect(shop.orderPlaced).toBe(false);
  });
});
