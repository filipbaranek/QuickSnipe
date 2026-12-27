// Cart verification, shop-agnostic: is our item in the cart, and is anything else in it?
// The result feeds the place-order guard (flow.stopReason): an automatic order is only placed
// when the cart provably contains exactly our item.

import { sameSize } from './sizes';
import type { CartLine, CartTarget, ProductRef } from './types';

export interface CartCheck {
  /** Every line was identified (product, size and quantity were all readable). */
  verified: boolean;
  /** Our line, if found. */
  target?: CartLine | undefined;
  /** Lines that are not our item, or that couldn't be identified. */
  otherLines: number;
}

/** Same product variant. A missing colour on either side counts as "can't tell" → same. */
export function sameProduct(a: ProductRef, b: ProductRef): boolean {
  if (a.productId !== b.productId) return false;
  return !a.colorId || !b.colorId || a.colorId === b.colorId;
}

export function isTargetLine(line: CartTarget, target: CartTarget): boolean {
  return (
    line.ref !== undefined &&
    target.ref !== undefined &&
    sameProduct(line.ref, target.ref) &&
    line.size !== '' &&
    sameSize(line.size, target.size)
  );
}

/** `lines` null = the cart couldn't be read at all. */
export function checkCart(lines: readonly CartLine[] | null, target: CartTarget): CartCheck {
  if (lines === null) return { verified: false, otherLines: 0 };
  let verified = target.ref !== undefined;
  let found: CartLine | undefined;
  let otherLines = 0;
  for (const line of lines) {
    if (line.ref === undefined || line.size === '' || line.quantity === null) verified = false;
    if (!found && isTargetLine(line, target)) found = line;
    else otherLines++;
  }
  return { verified, target: found, otherLines };
}
