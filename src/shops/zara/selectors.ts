// ★ Zara selector manifest: the ONE place to update when Zara changes its HTML.
//
// Status UNVERIFIED: these are educated guesses from Zara's public markup conventions
// (data-qa-* attributes, BEM class names). Each key lists candidates in priority order;
// `qs.probe()` / the site check report which candidate matched. Replace/add candidates from
// real captured HTML, bump `version`, and set `lastVerified` + `verifiedOn`.

import { defineManifest } from '../../core/selectors';

export const zaraSelectors = defineManifest({
  version: 1,
  lastVerified: '0000-00-00',
  verifiedOn: 'none',
  status: 'UNVERIFIED',
  pages: {
    product: {
      name: {
        description: 'product name heading',
        css: [
          '[data-qa-qualifier="product-detail-info-name"]',
          'h1[class*="product-detail-info__header-name"]',
          '.product-detail-info h1',
          'main h1',
        ],
        expect: { count: 'one', visible: true, looksLike: 'nonEmpty' },
      },
      price: {
        description: 'current price',
        css: [
          '[data-qa-qualifier="price-amount-current"] .money-amount__main',
          '.product-detail-info__price .price-current .money-amount__main',
          '.product-detail-info__price .money-amount__main',
          '.money-amount__main',
        ],
        expect: { visible: true, looksLike: 'price' },
      },
      color: {
        description: 'selected colour name',
        css: [
          '[data-qa-qualifier="product-detail-info-color"]',
          '.product-color-extended-name',
          '.product-detail-color-selector__selected-color-name',
        ],
        optional: true,
      },
      addToCart: {
        description: 'add-to-cart button',
        css: [
          'button[data-qa-action="add-to-cart"]',
          '[data-qa-action="add-to-cart"]',
          'button[class*="product-detail-cart-buttons__button"]',
          'main button',
        ],
        textKey: 'addToCart',
        expect: { count: 'one', visible: true, enabled: true, textKey: 'addToCart' },
      },
      /** Opens the size selector in the newer UI (where sizes are hidden until you click "Add").
       *  ⚠ Assumed to be the add button itself; verify it doesn't add one-size items directly. */
      sizeSelectorOpener: {
        description: 'button that opens the size selector',
        css: [
          '[data-qa-action="open-size-selector"]',
          'button[data-qa-action="add-to-cart"]',
          '[data-qa-action="add-to-cart"]',
        ],
        optional: true,
      },
      sizeList: {
        description: 'size list',
        css: [
          '[data-qa-qualifier="size-selector-sizes"]',
          'ul.size-selector-sizes',
          '[class*="size-selector-list"]',
          'ul.product-detail-size-selector__size-list',
          '[role="listbox"]',
        ],
        expect: { visible: true },
      },
      sizeOption: {
        description: 'one size option',
        within: 'sizeList',
        css: [
          '[data-qa-qualifier="size-selector-sizes-size"]',
          'li.size-selector-sizes__size',
          'li[class*="size-selector-list__item"]',
          'li.product-detail-size-selector__size-list-item',
          '[role="option"]',
          'li',
        ],
        expect: { count: 'oneOrMore', visible: true },
      },
      /** Searched inside a size option. */
      sizeLabel: {
        description: 'size label inside an option',
        css: [
          '[data-qa-qualifier="size-selector-sizes-size-label"]',
          '[class*="size-selector-sizes-size__label"]',
          '.product-size-info__main-label',
          '[class*="size__label"]',
        ],
        expect: { looksLike: 'size' },
      },
      /** Searched inside a size option: the element to click. Falls back to the option itself. */
      sizeButton: {
        description: 'clickable element of a size option',
        css: [
          'button[data-qa-action^="size-"]',
          '[data-qa-action^="size-"]',
          'button',
          '[role="button"]',
        ],
        optional: true,
      },
      cartCount: {
        description: 'cart item counter in the header',
        css: [
          '[data-qa-id="layout-header-go-to-cart-items-count"]',
          '[data-qa-id="layout-header-go-to-cart"] [class*="count"]',
          '[class*="layout-shop-cart-icon__count"]',
        ],
        optional: true,
      },
      addedConfirmation: {
        description: 'added-to-cart confirmation (dialog / notification)',
        css: [
          '[data-qa-qualifier="add-to-cart-confirmation"]',
          '[class*="add-to-cart-notification"]',
          '[class*="product-detail-cart-added"]',
          '[class*="added-to-cart"]',
        ],
        optional: true,
      },
    },
  },
});

/** How a size option shows its stock state. Each entry is matched against the option element
 *  itself and its descendants. */
export const zaraSizeState = {
  outOfStock: [
    '[data-qa-action="size-out-of-stock"]',
    '[data-qa-action="size-coming-soon"]',
    '[data-qa-action="size-back-soon"]',
    '[class*="--disabled"]',
    '[class*="--out-of-stock"]',
    '[class*="is-disabled"]',
    '[aria-disabled="true"]',
    '[disabled]',
  ],
  lowStock: ['[data-qa-action="size-low-on-stock"]', '[class*="--low-on-stock"]'],
} as const;

/** URL patterns, matched against the path AFTER the /<country>/<lang>/ prefix. */
export const zaraUrls = {
  product: /-p\d{6,}\.html$/,
  cart: /^shop\/cart\/?$/,
  checkout: /^(shop\/)?checkout(\/|$)/,
  checkoutAddress: /address/,
  checkoutDelivery: /(shipping|delivery)/,
  checkoutPayment: /payment/,
  checkoutReview: /(summary|review)/,
  confirmation: /(order-confirmation|confirmation|purchase-completed|thank)/,
  login: /^(logon|login|identification|signin)(\/|$)/,
} as const;

/** Visible words per site language, used for text-based selector fallbacks and sanity
 *  checks. Extend from Options → Zara → "Text overrides" without rebuilding. */
export const zaraTexts: Record<string, Record<string, string[]>> = {
  en: {
    addToCart: ['Add', 'Add to bag', 'Add to basket', 'Add to cart'],
    notifyMe: ['Notify me', 'Coming soon', 'Back soon', 'Similar products'],
    lowStock: ['Few items left', 'Last items'],
  },
  cs: {
    addToCart: ['Přidat', 'Přidat do košíku'],
    notifyMe: ['Upozornit', 'Upozornit mě', 'Již brzy', 'Podobné produkty'],
    lowStock: ['Posledních pár kusů', 'Poslední kusy'],
  },
};
