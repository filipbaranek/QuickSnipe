// Generic page driver: product page, cart and checkout, driven entirely by a shop's selector
// manifest, words and URL rules. No CSS strings and no shop names belong in this file.
// Complex shops subclass it and override single steps (see zara/driver.ts).

import type { DriverContext, PageDriver } from '../../core/adapter';
import { isTargetLine } from '../../core/cart';
import { DriverError } from '../../core/errors';
import { looksLikePayAction } from '../../core/pay-guard';
import { parsePrice } from '../../core/price';
import { maskText } from '../../core/redact';
import { looksLikeSize, normalizeSize, sameSize } from '../../core/sizes';
import type {
  CartLine,
  CartTarget,
  DeliveryPref,
  PageKind,
  ProductInfo,
  SizeOption,
  StepOutcome,
} from '../../core/types';
import { choiceTarget, choiceText, isChosen } from '../../dom/choice';
import { robustClick } from '../../dom/click';
import { chooseSelectOption, setInputValue } from '../../dom/input';
import { ManifestQuery } from '../../dom/query';
import { containsFolded, includesWords, labelOf, matchesWords, textOf } from '../../dom/text';
import { isEnabled, isVisible } from '../../dom/visibility';
import { waitFor, waitForOptional, waitForQuiet } from '../../dom/wait';
import type { ProductRef } from '../../core/types';
import {
  withAllKeys,
  CART_KEYS,
  CHECKOUT_KEYS,
  PRODUCT_KEYS,
  type CartKey,
  type CheckoutKey,
  type ProductKey,
  type SizeState,
  type StandardManifest,
} from './keys';

/** Everything the driver needs to know about a shop. */
export interface DriverConfig {
  shopName: string;
  selectors: StandardManifest;
  sizeState: SizeState;
  /** Words per text key for the site language. */
  texts: Readonly<Record<string, readonly string[]>>;
  classifyUrl(url: URL): PageKind;
  parseProductRef(url: URL): ProductRef | null;
}

/** How long to wait for a size click to add directly (newer UI) before clicking "Add". */
const DIRECT_ADD_GRACE_MS = 1200;
/** Sizes can render shortly after the page; wait this long before trying to open the selector. */
const SIZES_RENDER_GRACE_MS = 1500;
/** How long one "+"/"−" click may take to show the new quantity before we stop trying. */
const QUANTITY_CHANGE_TIMEOUT_MS = 4000;
/** Safety cap on "+"/"−" clicks in one setQuantity call. */
const MAX_QUANTITY_CLICKS = 12;
/** Checkout page "settled": no DOM changes for this long (React finished rendering)… */
const SETTLE_QUIET_MS = 250;
/** …or this long at most. */
const SETTLE_MAX_MS = 2500;
/** How long a clicked option may take to show as selected. */
const CHOICE_CONFIRM_MS = 2000;
/** placeOrder(): how long to look for the final button before giving up. */
const PAY_CLICK_LOCATE_MS = 5000;

export class SelectorDriver implements PageDriver {
  protected readonly product: ManifestQuery<ProductKey>;
  protected readonly cart: ManifestQuery<CartKey>;
  protected readonly co: ManifestQuery<CheckoutKey>;
  private countBeforeSizeClick: number | null = null;

  constructor(
    protected readonly doc: Document,
    protected readonly shop: DriverConfig,
    protected readonly ctx: DriverContext,
  ) {
    const { product, cart, checkout } = shop.selectors.pages;
    this.product = new ManifestQuery(withAllKeys(PRODUCT_KEYS, product), doc, shop.texts);
    this.cart = new ManifestQuery(withAllKeys(CART_KEYS, cart), doc, shop.texts);
    this.co = new ManifestQuery(withAllKeys(CHECKOUT_KEYS, checkout), doc, shop.texts);
  }

  private get url(): URL {
    return new URL(this.doc.location.href);
  }
  private get timeout(): number {
    return this.ctx.stepTimeoutMs;
  }

  detectPage(): Promise<PageKind> {
    const byUrl = this.shop.classifyUrl(this.url);
    if (byUrl === 'checkout') return Promise.resolve(this.checkoutScreen());
    // Confirmation pages may live at URLs we don't know yet: recognize them by content.
    if (byUrl === 'unknown' && this.isConfirmation()) return Promise.resolve('order-confirmation');
    return Promise.resolve(byUrl);
  }

  // ---- product page -------------------------------------------------------------------------

  async getProductInfo(): Promise<ProductInfo> {
    const nameEl = await this.product.wait('name', this.timeout);
    const priceEl = this.product.visible('price') ?? this.product.one('price');
    const price = parsePrice(textOf(priceEl)) ?? undefined;
    const color = textOf(this.product.one('color')) || undefined;
    return {
      name: textOf(nameEl),
      price,
      color,
      ref: this.shop.parseProductRef(this.url) ?? undefined,
    };
  }

  private visibleOptions(): Element[] {
    // An <option> has no box of its own while its <select> is closed: judge the <select>.
    return this.product.all('sizeOption').filter((o) => isVisible(o.closest('select') ?? o));
  }

  async getSizes(opts: { allowOpen?: boolean } = {}): Promise<SizeOption[]> {
    const present = () => this.visibleOptions().length > 0;
    if (!(await waitForOptional(present, { timeoutMs: SIZES_RENDER_GRACE_MS }))) {
      if (opts.allowOpen === false) {
        throw new DriverError('ELEMENT_NOT_FOUND', 'size list is not visible');
      }
      // Newer UI: sizes appear only after clicking "Add" (opens the size selector).
      const opener = this.product.visible('sizeSelectorOpener');
      if (!opener)
        throw new DriverError('ELEMENT_NOT_FOUND', 'no size list and no button to open it');
      this.ctx.log.debug('opening size selector');
      robustClick(opener, 'size selector button');
      await waitFor(() => present() || null, { timeoutMs: this.timeout, description: 'size list' });
    }
    const sizes = this.visibleOptions().map((o) => this.readOption(o));
    return sizes.filter((s) => s.label.length > 0);
  }

  private readOption(opt: Element): SizeOption {
    const labelEl = this.product.one('sizeLabel', opt);
    // Without a dedicated label element, take the first line (options often add "Notify me").
    const label = labelEl ? textOf(labelEl) : (textOf(opt).split(/\s{2,}|\n/)[0] ?? '');
    const has = (sels: readonly string[]) =>
      sels.some((s) => {
        try {
          return opt.matches(s) || opt.querySelector(s) !== null;
        } catch {
          return false;
        }
      });
    const notifyText = matchesWords(
      textOf(opt).replace(label, '').trim(),
      this.shop.texts.notifyMe ?? [],
    );
    return {
      label,
      available: isEnabled(opt) && !has(this.shop.sizeState.outOfStock) && !notifyText,
      lowStock: has(this.shop.sizeState.lowStock) || undefined,
    };
  }

  async selectSize(label: string): Promise<void> {
    const want = normalizeSize(label);
    // Wait briefly: React may re-render the list between reading and clicking.
    const opt = await waitFor(
      () => this.visibleOptions().find((o) => normalizeSize(this.readOption(o).label) === want),
      { timeoutMs: 2000, description: `size "${label}" in the size list` },
    );
    if (!this.readOption(opt).available) {
      throw new DriverError('NO_SIZE_AVAILABLE', `size "${label}" became unavailable`);
    }
    this.countBeforeSizeClick = this.cartCount();
    if (opt instanceof this.view.HTMLOptionElement) chooseSelectOption(opt);
    else robustClick(this.product.one('sizeButton', opt) ?? opt, `size ${label}`);
  }

  async addToCart(): Promise<void> {
    const before = this.countBeforeSizeClick ?? this.cartCount();
    const confirmed = () => this.addConfirmed(before);
    // Newer UI: clicking a size in the selector already adds it.
    if (await waitForOptional(confirmed, { timeoutMs: DIRECT_ADD_GRACE_MS })) return;

    const btn = this.product.visible('addToCart');
    if (!btn) throw new DriverError('ELEMENT_NOT_FOUND', 'add-to-cart button not found');
    robustClick(btn, 'add-to-cart button');
    await waitFor(() => confirmed() || null, {
      timeoutMs: this.timeout,
      description: 'add-to-cart confirmation (mini cart or cart counter)',
    });
  }

  private cartCount(): number | null {
    const m = /\d+/.exec(textOf(this.product.one('cartCount')));
    return m ? Number(m[0]) : null;
  }

  private addConfirmed(before: number | null): boolean {
    if (this.product.visible('addedConfirmation')) return true;
    const now = this.cartCount();
    return now !== null && now > (before ?? 0);
  }

  // ---- cart page ----------------------------------------------------------------------------

  private lines(): Element[] {
    return this.cart.all('line').filter(isVisible);
  }

  private isEmptyCart(): boolean {
    return this.cart.visible('empty') !== null || this.cart.visible('emptyText') !== null;
  }

  async readCart(): Promise<CartLine[] | null> {
    const rendered = await waitForOptional(() => this.lines().length > 0 || this.isEmptyCart(), {
      timeoutMs: this.timeout,
    });
    if (!rendered) return null;
    return this.lines().map((l) => this.readLine(l));
  }

  private readLine(line: Element): CartLine {
    const href = this.cart.one('lineLink', line)?.getAttribute('href');
    let ref;
    try {
      ref = href
        ? (this.shop.parseProductRef(new URL(href, this.doc.baseURI)) ?? undefined)
        : undefined;
    } catch {
      ref = undefined;
    }
    return {
      ref,
      size: sizeFromLineText(textOf(this.cart.one('lineSize', line))),
      quantity: this.lineQuantity(line),
      name: textOf(this.cart.one('lineName', line)) || undefined,
    };
  }

  private lineQuantity(line: Element): number | null {
    const el = this.cart.one('lineQuantity', line);
    if (!el) return null;
    const raw =
      el instanceof this.view.HTMLInputElement || el instanceof this.view.HTMLSelectElement
        ? el.value
        : textOf(el);
    const m = /\d+/.exec(raw);
    return m ? Number(m[0]) : null;
  }

  /** The page's window: `instanceof` checks must use its constructors (iframes, tests). */
  private get view(): Window & typeof globalThis {
    return this.doc.defaultView ?? window;
  }

  /** Our line: matched by product + size; else, if the cart has exactly one line of that
   *  size whose product link couldn't be read, that one. */
  private findLine(target: CartTarget): Element | null {
    const lines = this.lines().map((el) => ({ el, line: this.readLine(el) }));
    const exact = lines.find((l) => isTargetLine(l.line, target));
    if (exact) return exact.el;
    const loose = lines.filter((l) => !l.line.ref && sameSize(l.line.size, target.size));
    return loose.length === 1 ? (loose[0]?.el ?? null) : null;
  }

  private waitLine(target: CartTarget): Promise<Element> {
    return waitFor(() => this.findLine(target), {
      timeoutMs: this.timeout,
      description: `cart line for size ${target.size}`,
    });
  }

  async setQuantity(target: CartTarget, quantity: number): Promise<number> {
    let line = await this.waitLine(target);
    let q = this.lineQuantity(line);
    if (q === null) throw new DriverError('ELEMENT_NOT_FOUND', 'cart line quantity not found');

    // Some layouts use an <input>/<select> instead of +/− buttons.
    const field = this.cart.one('lineQuantity', line);
    const hasButtons =
      this.cart.one('quantityIncrease', line) !== null ||
      this.cart.one('quantityDecrease', line) !== null;
    if (!hasButtons && field instanceof this.view.HTMLInputElement) {
      setInputValue(field, String(quantity));
      return (await this.quantityAfterChange(target, q)) ?? q;
    }

    for (let i = 0; i < MAX_QUANTITY_CLICKS && q !== quantity; i++) {
      const key = q < quantity ? 'quantityIncrease' : 'quantityDecrease';
      if (key === 'quantityDecrease' && q <= 1) break; // "−" at 1 may remove the line
      const btn = this.cart.visible(key, line);
      if (!btn || !isEnabled(btn)) break; // shop limit reached (button disabled)
      robustClick(btn, key === 'quantityIncrease' ? 'quantity +' : 'quantity −');
      const next = await this.quantityAfterChange(target, q);
      if (next === null) break; // the shop didn't accept the change
      q = next;
      line = this.findLine(target) ?? line; // React may have replaced the line element
    }
    this.ctx.log.info(`cart quantity ${q} (wanted ${quantity})`);
    return q;
  }

  /** Waits until our line shows a quantity different from `before`; null on timeout. */
  private quantityAfterChange(target: CartTarget, before: number): Promise<number | null> {
    return waitForOptional(
      () => {
        const l = this.findLine(target);
        const v = l ? this.lineQuantity(l) : null;
        return v !== null && v !== before ? v : null;
      },
      { timeoutMs: QUANTITY_CHANGE_TIMEOUT_MS },
    );
  }

  async removeFromCart(target: CartTarget): Promise<void> {
    const line = await this.waitLine(target);
    const btn = this.cart.visible('lineRemove', line);
    if (!btn)
      throw new DriverError('ELEMENT_NOT_FOUND', 'remove button of the cart line not found');
    robustClick(btn, 'remove from cart');
    await waitFor(() => this.findLine(target) === null, {
      timeoutMs: this.timeout,
      description: 'cart line to disappear after removing it',
    });
  }

  async goToCheckout(): Promise<void> {
    const btn = await waitFor(
      () => {
        const b = this.cart.visible('continue');
        return b && isEnabled(b) ? b : null;
      },
      { timeoutMs: this.timeout, description: 'cart "Continue" button (enabled)' },
    );
    robustClick(btn, 'cart continue');
  }

  // ---- checkout -----------------------------------------------------------------------------
  // Each sub-task first checks whether its section is on the page at all (`notApplicable`
  // otherwise), so the same calls work for multi-page and single-page checkouts. Only saved
  // data is selected: an address form or a card-number form makes the step fail instead.

  private checkoutSettledOnce = false;

  /** Waits until the checkout page shows any part we know, then until React stops rendering. */
  private async checkoutSettled(): Promise<void> {
    if (this.checkoutSettledOnce) return;
    this.checkoutSettledOnce = true;
    await waitForOptional(() => CHECKOUT_MARKERS.some((k) => this.co.visible(k) !== null), {
      timeoutMs: this.timeout,
    });
    await waitForQuiet(this.doc.body, { quietMs: SETTLE_QUIET_MS, maxMs: SETTLE_MAX_MS });
  }

  private options(key: 'addressOption' | 'deliveryOption' | 'paymentOption'): Element[] {
    return this.co.all(key).filter(isVisible);
  }

  /** Selects an option unless it already is; waits briefly for the page to show it selected. */
  private async choose(key: 'addressOption' | 'deliveryOption' | 'paymentOption', opt: Element) {
    if (isChosen(opt)) return 'already selected';
    const index = this.options(key).indexOf(opt);
    robustClick(choiceTarget(opt), key);
    const confirmed = await waitForOptional(
      () => {
        const now = this.options(key)[index]; // React may have replaced the element
        return now !== undefined && isChosen(now);
      },
      { timeoutMs: CHOICE_CONFIRM_MS },
    );
    await waitForQuiet(this.doc.body, { quietMs: SETTLE_QUIET_MS, maxMs: SETTLE_MAX_MS });
    return confirmed ? 'selected' : 'clicked (selection state not visible)';
  }

  async confirmAddress(hint?: string): Promise<StepOutcome> {
    await this.checkoutSettled();
    const opts = this.options('addressOption');
    if (opts.length === 0) {
      if (this.co.visible('addressForm')) {
        return failed(
          `${this.shop.shopName} asks to type an address. Save one in your account there first (QuickSnipe never types addresses).`,
        );
      }
      return this.co.visible('addressSection')
        ? { status: 'done', detail: 'saved address shown' }
        : { status: 'notApplicable' };
    }
    let pick: Element | undefined;
    if (hint) {
      pick = opts.find((o) => containsFolded(choiceText(o), hint));
      // The hint is part of your address: keep it out of messages and logs.
      if (!pick) return failed('no saved address matches the "saved address hint" setting');
    } else {
      pick = opts.find(isChosen) ?? opts[0];
    }
    if (!pick) return { status: 'notApplicable' };
    return { status: 'done', detail: `address ${await this.choose('addressOption', pick)}` };
  }

  async selectDelivery(pref: DeliveryPref): Promise<StepOutcome> {
    await this.checkoutSettled();
    const opts = this.options('deliveryOption');
    if (opts.length === 0) {
      return this.co.visible('deliverySection')
        ? { status: 'done', detail: 'delivery shown (no choice offered)' }
        : { status: 'notApplicable' };
    }
    const words = this.shop.texts[DELIVERY_TEXT_KEY[pref.method]] ?? [];
    let candidates = opts.filter((o) => includesWords(choiceText(o), words));
    if (pref.optionLabel) {
      const label = pref.optionLabel;
      const pool = candidates.length ? candidates : opts;
      candidates = pool.filter((o) => containsFolded(choiceText(o), label));
      if (!candidates.length) return failed(`no delivery option "${label}"`);
    }
    if (!candidates.length && opts.length === 1 && pref.method === 'home') candidates = opts;
    if (!candidates.length) {
      const seen = opts.map((o) => choiceText(o).slice(0, 40)).join(' | ');
      return failed(`no "${pref.method}" delivery option found (offered: ${seen})`);
    }
    const pick = candidates.find(isChosen) ?? candidates[0];
    if (!pick) return { status: 'notApplicable' };
    const how = await this.choose('deliveryOption', pick);
    return {
      status: 'done',
      detail: `${pref.method}${pref.optionLabel ? ` / ${pref.optionLabel}` : ''}: ${how}`,
    };
  }

  async selectSavedCard(last4?: string): Promise<StepOutcome> {
    await this.checkoutSettled();
    const opts = this.options('paymentOption');
    if (opts.length === 0) {
      const section = this.co.visible('paymentSection');
      if (!section) return { status: 'notApplicable' };
      const shown = cardLast4Of(labelOf(section));
      if (!shown) return { status: 'notApplicable' };
      if (last4 && shown !== last4) return failed('a different card than configured is selected');
      return { status: 'done', detail: 'saved card shown' };
    }
    const cards = opts
      .map((el) => ({ el, last4: cardLast4Of(choiceText(el)) }))
      .filter((c) => c.last4 !== null);
    if (!cards.length) {
      return failed(
        `no saved card found. Save a card in your ${this.shop.shopName} account (QuickSnipe never types card numbers).`,
      );
    }
    const pick = last4
      ? cards.find((c) => c.last4 === last4)
      : (cards.find((c) => isChosen(c.el)) ?? cards[0]);
    if (!pick) return failed('no saved card with the configured last 4 digits');
    return { status: 'done', detail: `saved card ${await this.choose('paymentOption', pick.el)}` };
  }

  async fillCvvIfRequested(getCvv: () => Promise<string | null>): Promise<StepOutcome> {
    await this.checkoutSettled();
    const input = this.co.visible('cvvInput');
    // Not on the page, or inside the payment provider's iframe (not reachable; see README).
    if (!input || !(input instanceof this.view.HTMLInputElement))
      return { status: 'notApplicable' };
    if (input.value) return { status: 'done', detail: 'CVV already filled' };
    const cvv = await getCvv();
    if (cvv === null) {
      return failed(
        `${this.shop.shopName} asks for the CVV, but the vault is locked or "Fill CVV" is off`,
      );
    }
    setInputValue(input, cvv);
    return { status: 'done', detail: 'CVV filled' };
  }

  async continueCheckout(): Promise<void> {
    await this.checkoutSettled();
    const btn = await waitFor(
      () => {
        const b = this.co.visible('continue');
        return b && isEnabled(b) ? b : null;
      },
      {
        timeoutMs: this.timeout,
        description: `checkout "Continue" button (enabled)${this.errorSuffix()}`,
      },
    );
    // Defence in depth: never let a "continue" click be the pay button.
    const label = labelOf(btn);
    const pay = this.co.visible('placeOrder');
    if (
      looksLikePayAction(label, this.shop.texts.placeOrder ?? []) ||
      (pay !== null && (pay === btn || pay.contains(btn) || btn.contains(pay)))
    ) {
      throw new DriverError(
        'STEP_FAILED',
        `refusing to click "${label.slice(0, 40)}" as "continue": it looks like the pay button`,
      );
    }
    robustClick(btn, 'checkout continue');
  }

  async locatePlaceOrder(opts: { timeoutMs?: number } = {}): Promise<Element | null> {
    await this.checkoutSettled();
    return waitForOptional(
      () => {
        const b = this.co.visible('placeOrder');
        return b && isEnabled(b) ? b : null;
      },
      { timeoutMs: opts.timeoutMs ?? 0 },
    );
  }

  async placeOrder(): Promise<void> {
    const btn = await this.locatePlaceOrder({ timeoutMs: PAY_CLICK_LOCATE_MS });
    if (!btn) throw new DriverError('ELEMENT_NOT_FOUND', 'final pay button not found');
    robustClick(btn, 'place order');
  }

  /** " (page says: …)" if the shop shows an error message, for failure reasons. Masked: it may
   *  quote your address. */
  private errorSuffix(): string {
    const msg = textOf(this.co.visible('errorMessage')).slice(0, 80);
    return msg ? ` (page says: ${maskText(msg)})` : '';
  }

  /** For a checkout URL that doesn't name the step: tell it from what the page shows. */
  private checkoutScreen(): PageKind {
    if (this.isConfirmation()) return 'order-confirmation';
    if (this.co.visible('placeOrder')) return 'checkout-review';
    if (this.co.visible('paymentOption') || this.co.visible('cvvInput')) return 'checkout-payment';
    if (this.co.visible('deliveryOption')) return 'checkout-delivery';
    if (this.co.visible('addressOption') || this.co.visible('addressForm')) {
      return 'checkout-address';
    }
    return 'checkout';
  }

  private isConfirmation(): boolean {
    return this.co.visible('confirmation') !== null || this.co.visible('confirmationText') !== null;
  }
}

/** Sections whose appearance means "the checkout page has rendered". */
const CHECKOUT_MARKERS = [
  'addressSection',
  'addressOption',
  'addressForm',
  'deliverySection',
  'deliveryOption',
  'paymentSection',
  'paymentOption',
  'cvvInput',
  'continue',
  'placeOrder',
  'confirmation',
  'errorMessage',
] as const;

const DELIVERY_TEXT_KEY: Record<DeliveryPref['method'], string> = {
  home: 'deliveryHome',
  store: 'deliveryStore',
  pickupPoint: 'deliveryPickupPoint',
};

const failed = (reason: string): StepOutcome => ({ status: 'failed', reason });

/** "Visa •••• 1234", "**** 1234", "končiaca na 1234" → "1234". Null if no masked card number. */
export function cardLast4Of(text: string): string | null {
  const m =
    /(?:[*•·∙●xX]{2,}|\.{3,})\s*(\d{4})(?!\d)/.exec(text) ??
    /(?:ending in|končiac\p{L}* na|končící na|končí na)\s*(\d{4})(?!\d)/iu.exec(text);
  return m?.[1] ?? null;
}

/** "M | ECRU" / "Veľkosť: M" / "EU 42 · Black" → the token that looks like a size, else "". */
export function sizeFromLineText(text: string): string {
  for (const part of text.split(/[|·•,]/)) {
    const t = part.trim();
    const candidates = [t, t.replace(/^[\p{L}]+\s*:\s*/u, ''), t.replace(/^[\p{L}]+\s+/u, '')];
    const hit = candidates.find((c) => c && looksLikeSize(c));
    if (hit) return hit;
  }
  return '';
}
