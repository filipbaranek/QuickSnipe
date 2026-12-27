// Zara page driver. Product page and cart implemented; checkout follows in the next step.
// All selectors come from ./selectors.ts; no CSS strings belong in this file.

import type { DriverContext, PageDriver } from '../../core/adapter';
import { DriverError } from '../../core/errors';
import { parsePrice } from '../../core/price';
import { isTargetLine } from '../../core/cart';
import { looksLikeSize, normalizeSize, sameSize } from '../../core/sizes';
import type {
  CartLine,
  CartTarget,
  PageKind,
  ProductInfo,
  SizeOption,
  StepOutcome,
} from '../../core/types';
import { robustClick } from '../../dom/click';
import { setInputValue } from '../../dom/input';
import { ManifestQuery } from '../../dom/query';
import { matchesWords, textOf } from '../../dom/text';
import { isEnabled, isVisible } from '../../dom/visibility';
import { waitFor, waitForOptional } from '../../dom/wait';
import { zaraSelectors, zaraSizeState } from './selectors';
import { effectiveTexts, type ZaraSettings } from './settings';
import { classifyZaraUrl, parseZaraProductRef } from './urls';

type ProductKey = keyof typeof zaraSelectors.pages.product;
type CartKey = keyof typeof zaraSelectors.pages.cart;

/** How long to wait for a size click to add directly (newer UI) before clicking "Add". */
const DIRECT_ADD_GRACE_MS = 1200;
/** Sizes can render shortly after the page; wait this long before trying to open the selector. */
const SIZES_RENDER_GRACE_MS = 1500;
/** How long one "+"/"−" click may take to show the new quantity before we stop trying. */
const QUANTITY_CHANGE_TIMEOUT_MS = 4000;
/** Safety cap on "+"/"−" clicks in one setQuantity call. */
const MAX_QUANTITY_CLICKS = 12;

const notYet = (what: string): never => {
  throw new DriverError('STEP_FAILED', `Zara ${what} is not implemented yet`);
};
const notYetOutcome = (what: string): Promise<StepOutcome> =>
  Promise.resolve({ status: 'failed', reason: `Zara ${what} is not implemented yet` });

export class ZaraPageDriver implements PageDriver {
  private readonly texts: Record<string, string[]>;
  private readonly product: ManifestQuery<ProductKey>;
  private readonly cart: ManifestQuery<CartKey>;
  private countBeforeSizeClick: number | null = null;

  constructor(
    private readonly doc: Document,
    settings: ZaraSettings,
    private readonly ctx: DriverContext,
  ) {
    this.texts = effectiveTexts(settings);
    this.product = new ManifestQuery<ProductKey>(zaraSelectors.pages.product, doc, this.texts);
    this.cart = new ManifestQuery<CartKey>(zaraSelectors.pages.cart, doc, this.texts);
  }

  private get url(): URL {
    return new URL(this.doc.location.href);
  }
  private get timeout(): number {
    return this.ctx.stepTimeoutMs;
  }

  detectPage(): Promise<PageKind> {
    return Promise.resolve(classifyZaraUrl(this.url));
  }

  // ---- product page -------------------------------------------------------------------------

  async getProductInfo(): Promise<ProductInfo> {
    const nameEl = await this.product.wait('name', this.timeout);
    const priceEl = this.product.visible('price') ?? this.product.one('price');
    const price = parsePrice(textOf(priceEl)) ?? undefined;
    const color = textOf(this.product.one('color')) || undefined;
    return { name: textOf(nameEl), price, color, ref: parseZaraProductRef(this.url) ?? undefined };
  }

  private visibleOptions(): Element[] {
    return this.product.all('sizeOption').filter(isVisible);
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
      this.texts.notifyMe ?? [],
    );
    return {
      label,
      available: !has(zaraSizeState.outOfStock) && !notifyText,
      lowStock: has(zaraSizeState.lowStock) || undefined,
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
    robustClick(this.product.one('sizeButton', opt) ?? opt, `size ${label}`);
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
      ref = href ? (parseZaraProductRef(new URL(href, this.doc.baseURI)) ?? undefined) : undefined;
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

  // ---- checkout: next step ------------------------------------------------------------------
  confirmAddress(): Promise<StepOutcome> {
    return notYetOutcome('checkout (address)');
  }
  selectDelivery(): Promise<StepOutcome> {
    return notYetOutcome('checkout (delivery)');
  }
  selectSavedCard(): Promise<StepOutcome> {
    return notYetOutcome('checkout (payment)');
  }
  fillCvvIfRequested(): Promise<StepOutcome> {
    return notYetOutcome('checkout (CVV)');
  }
  continueCheckout(): Promise<void> {
    return notYet('checkout');
  }
  locatePlaceOrder(): Promise<Element | null> {
    return Promise.resolve(null);
  }
  placeOrder(): Promise<void> {
    return notYet('checkout (place order)');
  }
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
