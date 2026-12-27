// The selector keys SelectorDriver understands. A shop's manifest defines the ones it needs;
// what a missing key means is described here.

import type { SelectorManifest, SelectorSpec } from '../../core/selectors';

export const PRODUCT_KEYS = [
  'name', // required
  'price', // required for "max price"
  'color',
  'addToCart', // required
  'sizeSelectorOpener', // button that reveals the sizes, if they are hidden at first
  'cartCount', // cart counter in the header: confirms that adding worked
  'addedConfirmation', // or a message/panel that confirms it (one of the two is required)
  'sizeList',
  'sizeOption', // required: one element per size, or the <option>s of a <select>
  'sizeLabel', // inside the option; without it, the option's first line of text is used
  'sizeButton', // inside the option; without it, the option itself is clicked
] as const;

export const CART_KEYS = [
  'items',
  'line', // required
  'lineLink', // required for automatic ordering: tells which product a line is
  'lineName',
  'lineSize', // required
  'lineQuantity', // required for automatic ordering
  'quantityIncrease',
  'quantityDecrease',
  'lineRemove', // required for the full site check
  'linePrice',
  'empty', // `empty` or `emptyText` tells "cart is empty" from "cart can't be read"
  'emptyText',
  'continue', // required
] as const;

export const CHECKOUT_KEYS = [
  'addressSection',
  'addressOption',
  'addressForm',
  'deliverySection',
  'deliveryOption',
  'paymentSection',
  'paymentOption',
  'cvvInput',
  'continue',
  'placeOrder', // required
  'confirmation', // `confirmation` or `confirmationText` recognizes a placed order
  'confirmationText',
  'errorMessage',
] as const;

export type ProductKey = (typeof PRODUCT_KEYS)[number];
export type CartKey = (typeof CART_KEYS)[number];
export type CheckoutKey = (typeof CHECKOUT_KEYS)[number];

type Specs<K extends string> = Readonly<Partial<Record<K, SelectorSpec>>>;

/** A manifest that only uses keys the driver knows (a typo is a compile error). */
export interface StandardManifest extends SelectorManifest {
  pages: {
    readonly product: Specs<ProductKey> & Readonly<Record<string, SelectorSpec>>;
    readonly cart: Specs<CartKey> & Readonly<Record<string, SelectorSpec>>;
    readonly checkout: Specs<CheckoutKey> & Readonly<Record<string, SelectorSpec>>;
  };
}

/** How a size option shows its stock state: selectors matched against the option itself and
 *  its descendants. Disabled options always count as sold out. */
export interface SizeState {
  outOfStock: readonly string[];
  lowStock: readonly string[];
}

const NOT_USED: SelectorSpec = { description: 'not used by this shop', css: [], optional: true };

/** Fills in the keys a shop left out, so the driver can ask for any of them. */
export function withAllKeys<K extends string>(
  keys: readonly K[],
  specs: Readonly<Record<string, SelectorSpec>>,
): Record<K, SelectorSpec> {
  return Object.fromEntries(keys.map((k) => [k, specs[k] ?? NOT_USED])) as Record<K, SelectorSpec>;
}
