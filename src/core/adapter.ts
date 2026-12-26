// The shop interface ("abstract base classes"). The core only ever talks to these.
//
// ShopAdapter: runs anywhere (service worker, UI, content script). URL logic, settings, API.
// PageDriver:  exists only inside a content script for one page load. Touches the DOM.

import type { z } from 'zod';
import type { Logger } from './log';
import type {
  CartLine,
  DeliveryPref,
  PageKind,
  ProductInfo,
  ProductRef,
  ShopId,
  SizeOption,
  StepOutcome,
} from './types';
import type { Result } from './result';

/** Describes one settings field so the options page can render it without shop-specific UI. */
export interface FieldDescriptor {
  /** Dot path inside the shop's settings object, e.g. "delivery.method". */
  path: string;
  label: string;
  kind: 'text' | 'url' | 'number' | 'boolean' | 'select' | 'list';
  help?: string | undefined;
  placeholder?: string | undefined;
  options?: readonly { value: string; label: string }[] | undefined;
}

export interface ShopSettingsDefinition<S> {
  /** Must have defaults for every field: `schema.parse({})` yields the default settings. */
  schema: z.ZodType<S>;
  fields: readonly FieldDescriptor[];
}

export type ApiError =
  | { kind: 'network'; message: string }
  | { kind: 'http'; status: number }
  | { kind: 'schema'; message: string };

export interface StockApi<S> {
  /** Unofficial JSON endpoint. Validated with zod; any error → the core falls back to the DOM. */
  fetchStock(ref: ProductRef, settings: S): Promise<Result<SizeOption[], ApiError>>;
}

export interface DriverContext {
  log: Logger;
  /** Per-step budget for waiting on elements. */
  stepTimeoutMs: number;
}

export interface ShopAdapter<S = unknown> {
  readonly id: ShopId;
  readonly displayName: string;
  /** Match patterns; must be covered by the manifest's host_permissions. */
  readonly hostPatterns: readonly string[];
  readonly settings: ShopSettingsDefinition<S>;

  matches(url: URL): boolean;
  /** Cheap guess from the URL alone; the driver confirms with detectPage(). */
  classifyUrl(url: URL, settings: S): PageKind;
  parseProductRef(url: URL): ProductRef | null;
  cartUrl(settings: S): string;

  stockApi?: StockApi<S> | undefined;
  createDriver(doc: Document, settings: S, ctx: DriverContext): PageDriver;
}

/**
 * DOM operations for one page. Methods that don't apply to the current page must return
 * quickly: `notApplicable` for checkout sub-tasks, or throw DriverError otherwise.
 * Waiting is done with MutationObserver-based helpers, never fixed sleeps.
 */
export interface PageDriver {
  detectPage(): Promise<PageKind>;

  // product page
  getProductInfo(): Promise<ProductInfo>;
  getSizes(): Promise<SizeOption[]>;
  selectSize(label: string): Promise<void>;
  /** Resolves once the shop confirms the add (mini-cart, counter change, …). */
  addToCart(): Promise<void>;

  // cart
  /** Sets the line's quantity; returns the quantity the shop actually accepted. */
  setQuantity?(line: CartLine): Promise<number>;
  removeFromCart(line: CartLine): Promise<void>;
  goToCheckout(): Promise<void>;

  // checkout sub-tasks (called on every checkout page until done; may be on one page or many)
  confirmAddress(hint?: string): Promise<StepOutcome>;
  selectDelivery(pref: DeliveryPref): Promise<StepOutcome>;
  selectSavedCard(last4?: string): Promise<StepOutcome>;
  /** `getCvv` asks the background (vault); returns null if locked/disabled. */
  fillCvvIfRequested(getCvv: () => Promise<string | null>): Promise<StepOutcome>;
  /** Clicks the page's "continue" button to move to the next checkout step. */
  continueCheckout(): Promise<void>;

  /** Finds the final pay/place-order button (visible + enabled), or null. Never clicks. */
  locatePlaceOrder(opts?: { timeoutMs?: number }): Promise<Element | null>;
  /** Clicks it. Only ever called by the core after its guards (see flow.stopReason). */
  placeOrder(): Promise<void>;
}
