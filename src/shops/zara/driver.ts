// Zara page driver. Product page implemented; cart and checkout follow in the next steps.
// All selectors come from ./selectors.ts; no CSS strings belong in this file.

import type { DriverContext, PageDriver } from '../../core/adapter';
import { DriverError } from '../../core/errors';
import { parsePrice } from '../../core/price';
import { normalizeSize } from '../../core/sizes';
import type { PageKind, ProductInfo, SizeOption, StepOutcome } from '../../core/types';
import { robustClick } from '../../dom/click';
import { ManifestQuery } from '../../dom/query';
import { matchesWords, textOf } from '../../dom/text';
import { isVisible } from '../../dom/visibility';
import { waitFor, waitForOptional } from '../../dom/wait';
import { zaraSelectors, zaraSizeState } from './selectors';
import { effectiveTexts, type ZaraSettings } from './settings';
import { classifyZaraUrl, parseZaraProductRef } from './urls';

type ProductKey = keyof typeof zaraSelectors.pages.product;

/** How long to wait for a size click to add directly (newer UI) before clicking "Add". */
const DIRECT_ADD_GRACE_MS = 1200;
/** Sizes can render shortly after the page; wait this long before trying to open the selector. */
const SIZES_RENDER_GRACE_MS = 1500;

const notYet = (what: string): never => {
  throw new DriverError('STEP_FAILED', `Zara ${what} is not implemented yet`);
};
const notYetOutcome = (what: string): Promise<StepOutcome> =>
  Promise.resolve({ status: 'failed', reason: `Zara ${what} is not implemented yet` });

export class ZaraPageDriver implements PageDriver {
  private readonly texts: Record<string, string[]>;
  private readonly product: ManifestQuery<ProductKey>;
  private countBeforeSizeClick: number | null = null;

  constructor(
    private readonly doc: Document,
    settings: ZaraSettings,
    private readonly ctx: DriverContext,
  ) {
    this.texts = effectiveTexts(settings);
    this.product = new ManifestQuery<ProductKey>(zaraSelectors.pages.product, doc, this.texts);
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

  // ---- cart & checkout: next steps ----------------------------------------------------------

  removeFromCart(): Promise<void> {
    return notYet('cart page');
  }
  goToCheckout(): Promise<void> {
    return notYet('cart page');
  }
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
