// Shared, shop-agnostic domain types. Everything here must stay JSON-serializable, because it is
// stored in chrome.storage and passed between the service worker and content scripts.

export type ShopId = string;

export const PAGE_KINDS = [
  'product',
  'cart',
  /** A checkout page whose step can't be told from the URL (single-page checkouts). */
  'checkout',
  'checkout-address',
  'checkout-delivery',
  'checkout-payment',
  'checkout-review',
  'order-confirmation',
  'login',
  'unknown',
] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

export const isCheckoutPage = (k: PageKind): boolean =>
  k === 'checkout' || k.startsWith('checkout-');

/** Identifies a product variant within a shop (e.g. Zara product id + colour id). */
export interface ProductRef {
  productId: string;
  colorId?: string | undefined;
}

export interface Price {
  amount: number;
  /** ISO 4217 code when known ("EUR", "CZK"), otherwise "". */
  currency: string;
}

export interface ProductInfo {
  name: string;
  color?: string | undefined;
  price?: Price | undefined;
  ref?: ProductRef | undefined;
}

export interface SizeOption {
  label: string;
  available: boolean;
  lowStock?: boolean | undefined;
}

export type DeliveryMethod = 'home' | 'store' | 'pickupPoint';

export interface DeliveryPref {
  method: DeliveryMethod;
  /** Optional visible label of a specific option (e.g. "Standard"). */
  optionLabel?: string | undefined;
}

/** Identifies our line in the cart. */
export interface CartTarget {
  ref?: ProductRef | undefined;
  size: string;
}

/** A line in the cart as read from the page. Unknown parts are undefined / "" / null. */
export interface CartLine extends CartTarget {
  quantity: number | null;
  name?: string | undefined;
}

/** Result of one checkout sub-task. `notApplicable` = this page doesn't have that section. */
export type StepOutcome =
  | { status: 'done' | 'skipped' | 'notApplicable'; detail?: string | undefined }
  | { status: 'failed'; reason: string };

export type CheckoutTask = 'address' | 'delivery' | 'payment' | 'cvv';

export type FailureCode =
  | 'NOT_LOGGED_IN'
  | 'NO_SIZE_AVAILABLE'
  | 'PRICE_TOO_HIGH'
  | 'PRICE_UNKNOWN'
  | 'ELEMENT_NOT_FOUND'
  | 'STEP_FAILED'
  | 'STUCK'
  | 'TIMEOUT'
  | 'UNEXPECTED_PAGE'
  | 'TAB_CLOSED'
  | 'HEALTH_CHECK_FAILED'
  | 'INTERNAL';
