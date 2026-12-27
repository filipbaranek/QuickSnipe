import { describe, expect, it } from 'vitest';
import { checkCart, isTargetLine, sameProduct } from '../../src/core/cart';
import type { CartLine } from '../../src/core/types';

const OURS = { productId: '123', colorId: '7' };
const target = { ref: OURS, size: 'M' };
const line = (over: Partial<CartLine> = {}): CartLine => ({
  ref: OURS,
  size: 'M',
  quantity: 1,
  ...over,
});

describe('cart check', () => {
  it('sameProduct: colour must match when both sides know it', () => {
    expect(sameProduct(OURS, { productId: '123', colorId: '7' })).toBe(true);
    expect(sameProduct(OURS, { productId: '123' })).toBe(true);
    expect(sameProduct(OURS, { productId: '123', colorId: '8' })).toBe(false);
    expect(sameProduct(OURS, { productId: '124', colorId: '7' })).toBe(false);
  });

  it('isTargetLine: product + size ("EU 42" ~ "42")', () => {
    expect(isTargetLine(line(), target)).toBe(true);
    expect(isTargetLine(line({ size: 'L' }), target)).toBe(false);
    expect(isTargetLine(line({ size: 'EU 42' }), { ref: OURS, size: '42' })).toBe(true);
    expect(isTargetLine(line({ size: '' }), target)).toBe(false);
    expect(isTargetLine(line({ ref: undefined }), target)).toBe(false);
  });

  it('only our item → verified, no other lines', () => {
    expect(checkCart([line({ quantity: 2 })], target)).toEqual({
      verified: true,
      target: line({ quantity: 2 }),
      otherLines: 0,
    });
  });

  it('other products and other sizes of ours count as other lines', () => {
    const r = checkCart([line({ ref: { productId: '9' } }), line({ size: 'L' }), line()], target);
    expect(r).toMatchObject({ verified: true, otherLines: 2, target: line() });
  });

  it('any unidentified line → unverified (we cannot tell what would be ordered)', () => {
    expect(checkCart([line(), line({ ref: undefined, size: 'S' })], target)).toMatchObject({
      verified: false,
      otherLines: 1,
    });
    expect(checkCart([line({ quantity: null })], target).verified).toBe(false);
  });

  it('unreadable cart (null) → unverified; empty cart → verified without our line', () => {
    expect(checkCart(null, target)).toEqual({ verified: false, otherLines: 0 });
    expect(checkCart([], target)).toEqual({ verified: true, target: undefined, otherLines: 0 });
  });

  it('no product ref for the watched item → never verified', () => {
    expect(checkCart([line()], { size: 'M' }).verified).toBe(false);
  });
});
