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
        stable: true,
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
        stable: true,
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
        notTextKey: 'addToFavourites',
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
        revealedBy: 'sizes',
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
        revealedBy: 'sizes',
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
        revealedBy: 'sizes',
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
        revealedBy: 'sizes',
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

    // ---- cart page (…/shop/cart) ----------------------------------------------------------
    // Sub-keys of a line use `within: 'line'`; the driver passes the line element as root.
    cart: {
      items: {
        description: 'cart item list',
        css: [
          '[data-qa-id="shop-cart-items"]',
          '[class*="shop-cart-item-list"]',
          '.shop-cart-items',
          'main',
          'body',
        ],
      },
      line: {
        description: 'one cart line (product + size + quantity)',
        within: 'items',
        css: [
          '[data-qa-id="shop-cart-item"]',
          '.shop-cart-item',
          'li[class*="shop-cart-item"]:not([class*="__"])',
          '[class*="cart-item"]:not([class*="__"]):not([class*="-list"])',
        ],
        expect: { count: 'oneOrMore', visible: true },
      },
      lineLink: {
        description: 'product link in a line (product id + colour v1 come from its URL)',
        within: 'line',
        css: ['a[data-qa-id*="product"][href*=".html"]', 'a[href*=".html"]'],
        expect: { visible: true },
      },
      lineName: {
        description: 'product name in a line',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-name"]',
          '[class*="item-header__name"]',
          '[class*="item-name"]',
          'a[href*=".html"]:not(:has(img))',
        ],
        optional: true,
      },
      lineSize: {
        description: 'size in a line (may also contain the colour, e.g. "M | ECRU")',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-size"]',
          '[class*="details-base__size"]',
          '[class*="item-size"]',
          '[class*="__size"]',
        ],
        expect: { visible: true, looksLike: 'nonEmpty' },
      },
      lineQuantity: {
        description: 'quantity in a line (input value or text)',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-quantity"]',
          'input[class*="quantity"]',
          '[class*="quantity-selector"] input',
          '[class*="quantity"] input',
          '[class*="quantity__value"]',
          '[class*="quantity"]',
        ],
        expect: { visible: true },
      },
      quantityIncrease: {
        description: '"+" button of a line',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-quantity-increase"]',
          'button[data-qa-action*="increase"]',
          '[class*="quantity"] button[class*="increase"]',
          '[class*="quantity"] button[class*="plus"]',
          '[class*="quantity"] button:last-of-type',
        ],
        optional: true,
      },
      quantityDecrease: {
        description: '"−" button of a line',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-quantity-decrease"]',
          'button[data-qa-action*="decrease"]',
          '[class*="quantity"] button[class*="decrease"]',
          '[class*="quantity"] button[class*="minus"]',
          '[class*="quantity"] button:first-of-type',
        ],
        optional: true,
      },
      lineRemove: {
        description: 'remove button of a line',
        within: 'line',
        css: [
          '[data-qa-id="shop-cart-item-delete"]',
          'button[data-qa-action*="delete"]',
          'button[data-qa-action*="remove"]',
          'button[aria-label]',
          'button',
        ],
        textKey: 'remove',
        expect: { visible: true },
      },
      linePrice: {
        description: 'price of a line',
        within: 'line',
        css: ['[data-qa-id="shop-cart-item-price"]', '.money-amount__main'],
        optional: true,
      },
      empty: {
        description: 'empty-cart state',
        css: [
          '[data-qa-id="shop-cart-empty"]',
          '[class*="shop-cart-empty"]',
          '[class*="cart-empty"]',
        ],
        optional: true,
      },
      emptyText: {
        description: 'empty-cart message (by text)',
        css: ['main h1, main h2, main p, main span'],
        textKey: 'cartEmpty',
        optional: true,
      },
      continue: {
        description: '"Continue" button to checkout',
        css: [
          '[data-qa-id="shop-continue"]',
          '[data-qa-action="shop-continue"]',
          'button[data-qa-action*="continue"]',
          '[class*="shop-cart-footer"] button',
          '[class*="cart-footer"] button',
          'button',
        ],
        textKey: 'continue',
        notTextKey: 'continueShopping',
        expect: { count: 'one', visible: true, enabled: true, textKey: 'continue' },
      },
    },

    // ---- checkout pages (…/shop/checkout/…) ---------------------------------------------------
    // Every key is optional: each page shows only some of them. The driver checks which are
    // present; the selector check validates them on the page they belong to.
    checkout: {
      addressSection: {
        description: 'delivery address block',
        css: [
          '[data-qa-id*="shipping-address"]',
          '[data-qa-id*="delivery-address"]',
          '[class*="shipping-address"]',
          '[class*="delivery-address"]',
          '[class*="address-selector"]',
          '[class*="checkout-address"]',
        ],
        optional: true,
      },
      addressOption: {
        description: 'one selectable saved address',
        css: [
          '[data-qa-id*="address-item"]',
          '[class*="address-list"] [role="radio"]',
          '[class*="address-list"] li',
          '[class*="address-selector"] [role="radio"]',
          '[class*="address"] input[type="radio"]',
        ],
        optional: true,
      },
      addressForm: {
        description: 'address entry form (QuickSnipe never fills it)',
        css: [
          'input[autocomplete="address-line1"]',
          'input[autocomplete="street-address"]',
          'input[name*="street" i]',
          'input[name="address" i]',
        ],
        optional: true,
      },
      deliverySection: {
        description: 'delivery method block',
        css: [
          '[data-qa-id*="shipping-method"]',
          '[data-qa-id*="delivery-method"]',
          '[class*="shipping-method"]',
          '[class*="delivery-method"]',
          '[class*="delivery-options"]',
        ],
        optional: true,
      },
      deliveryOption: {
        description: 'one delivery method / option',
        css: [
          '[data-qa-id*="shipping-method-item"]',
          '[data-qa-id*="delivery-method-item"]',
          '[class*="shipping-method"] [role="radio"]',
          '[class*="shipping-method"] li',
          '[class*="delivery-method"] [role="radio"]',
          '[class*="delivery-method"] li',
          '[class*="delivery-option"]',
        ],
        optional: true,
      },
      paymentSection: {
        description: 'payment method block',
        css: [
          '[data-qa-id*="payment-method"]',
          '[class*="payment-method"]',
          '[class*="payment-list"]',
          '[class*="payment-options"]',
        ],
        optional: true,
      },
      paymentOption: {
        description: 'one payment option (saved cards show •••• 1234)',
        css: [
          '[data-qa-id*="payment-method-item"]',
          '[data-qa-id*="saved-card"]',
          '[class*="payment-method"] [role="radio"]',
          '[class*="payment-method"] li',
          '[class*="payment-list"] li',
          '[class*="saved-card"]',
          '[class*="payment-option"]',
        ],
        optional: true,
      },
      cvvInput: {
        description: 'CVV field of the saved card (only if Zara asks)',
        css: [
          'input[autocomplete="cc-csc"]',
          'input[name*="cvv" i]',
          'input[name*="cvc" i]',
          'input[id*="cvv" i]',
          'input[name*="securityCode" i]',
          'input[aria-label*="CVV" i]',
          'input[placeholder*="CVV" i]',
        ],
        optional: true,
      },
      continue: {
        description: '"Continue" button to the next checkout step',
        css: [
          '[data-qa-id="shop-continue"]',
          '[data-qa-action="shop-continue"]',
          'button[data-qa-action*="continue"]',
          '[class*="checkout-footer"] button',
          '[class*="layout-checkout"] button',
          'button',
        ],
        textKey: 'continue',
        notTextKey: ['continueShopping', 'placeOrder'],
        optional: true,
      },
      placeOrder: {
        description: 'FINAL pay / place-order button (only ever clicked by the core guard)',
        css: [
          '[data-qa-id*="authorize-payment"]',
          '[data-qa-action*="authorize"]',
          '[data-qa-id*="place-order"]',
          '[data-qa-action*="place-order"]',
          'button',
        ],
        textKey: 'placeOrder',
        optional: true,
        expect: { count: 'one', visible: true, textKey: 'placeOrder' },
      },
      confirmation: {
        description: 'order confirmation block',
        css: [
          '[data-qa-id*="order-confirmation"]',
          '[class*="order-confirmation"]',
          '[class*="purchase-confirmation"]',
          '[class*="thank-you"]',
        ],
        optional: true,
      },
      confirmationText: {
        description: 'order confirmation message (by text)',
        css: ['main h1, main h2, main p'],
        textKey: 'orderConfirmed',
        optional: true,
      },
      errorMessage: {
        description: 'error message shown by the shop',
        css: ['[role="alert"]', '[class*="error-message"]', '[class*="form-error"]'],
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
 *  checks. Matching ignores case and diacritics and is by prefix ("Pridať" matches "PRIDAŤ DO
 *  KOŠÍKA"). English is always added as a fallback. ⚠ UNVERIFIED guesses: confirm against the
 *  live site; extend from Options → Zara → "Text overrides" without rebuilding. */
export const zaraTexts: Record<string, Record<string, string[]>> = {
  sk: {
    addToCart: ['Pridať', 'Pridať do košíka'],
    addToFavourites: ['Pridať do obľúbených', 'Obľúbené'],
    notifyMe: ['Upozorniť', 'Upozorniť ma', 'Dajte mi vedieť', 'Čoskoro', 'Podobné'],
    lowStock: ['Posledné kusy', 'Posledných pár kusov', 'Málo kusov', 'Len pár kusov'],
    continue: ['Pokračovať', 'K pokladni'],
    continueShopping: ['Pokračovať v nákupe', 'Pokračovať v nakupovaní'],
    remove: ['Odstrániť', 'Vymazať', 'Odobrať'],
    cartEmpty: ['Košík je prázdny', 'Váš košík je prázdny', 'Nákupný košík je prázdny'],
    placeOrder: [
      'Autorizovať platbu',
      'Objednať a zaplatiť',
      'Potvrdiť a zaplatiť',
      'Pokračovať a zaplatiť',
      'Zaplatiť teraz',
      'Dokončiť nákup',
      'Dokončiť objednávku',
      'Potvrdiť objednávku',
    ],
    deliveryHome: ['Domov', 'Doručenie domov', 'Doručenie na adresu', 'Na adresu', 'Kuriér'],
    deliveryStore: ['V obchode', 'Vyzdvihnutie v obchode', 'Výdaj v obchode', 'Obchod', 'Predajňa'],
    deliveryPickupPoint: ['Výdajné miesto', 'Výdajné miesta', 'Odberné miesto', 'Box'],
    orderConfirmed: [
      'Ďakujeme za objednávku',
      'Ďakujeme za váš nákup',
      'Ďakujeme za nákup',
      'Objednávka bola prijatá',
    ],
  },
  en: {
    addToCart: ['Add', 'Add to bag', 'Add to basket', 'Add to cart'],
    addToFavourites: ['Add to favourites', 'Add to favorites', 'Favourites', 'Favorites'],
    notifyMe: ['Notify me', 'Coming soon', 'Back soon', 'Similar products'],
    lowStock: ['Few items left', 'Last items'],
    continue: ['Continue', 'Checkout', 'Proceed to checkout', 'Next'],
    continueShopping: ['Continue shopping'],
    remove: ['Remove', 'Delete'],
    cartEmpty: ['Your basket is empty', 'Your cart is empty', 'Your bag is empty'],
    placeOrder: [
      'Authorize payment',
      'Authorise payment',
      'Place order',
      'Pay now',
      'Confirm and pay',
      'Complete purchase',
      'Complete order',
    ],
    deliveryHome: ['Home', 'Home delivery', 'Delivery to your address', 'Standard delivery'],
    deliveryStore: ['In store', 'Store', 'Pick up in store', 'Collect in store', 'Click & Collect'],
    deliveryPickupPoint: ['Pick-up point', 'Pickup point', 'Collection point', 'Drop point'],
    orderConfirmed: [
      'Thank you for your order',
      'Thank you for your purchase',
      'Order confirmed',
      'Your order has been placed',
    ],
  },
  cs: {
    addToCart: ['Přidat', 'Přidat do košíku'],
    addToFavourites: ['Přidat do oblíbených', 'Oblíbené'],
    notifyMe: ['Upozornit', 'Upozornit mě', 'Již brzy', 'Podobné produkty'],
    lowStock: ['Posledních pár kusů', 'Poslední kusy'],
    continue: ['Pokračovat', 'K pokladně'],
    continueShopping: ['Pokračovat v nákupu', 'Pokračovat v nakupování'],
    remove: ['Odstranit', 'Smazat', 'Odebrat'],
    cartEmpty: ['Košík je prázdný', 'Váš košík je prázdný', 'Nákupní košík je prázdný'],
    placeOrder: [
      'Autorizovat platbu',
      'Objednat a zaplatit',
      'Potvrdit a zaplatit',
      'Pokračovat a zaplatit',
      'Zaplatit nyní',
      'Dokončit nákup',
      'Dokončit objednávku',
      'Potvrdit objednávku',
    ],
    deliveryHome: ['Domů', 'Doručení domů', 'Doručení na adresu', 'Na adresu', 'Kurýr'],
    deliveryStore: ['V obchodě', 'Vyzvednutí v obchodě', 'Výdej v obchodě', 'Obchod', 'Prodejna'],
    deliveryPickupPoint: ['Výdejní místo', 'Výdejní místa', 'Odběrné místo', 'Box'],
    orderConfirmed: ['Děkujeme za objednávku', 'Děkujeme za nákup', 'Objednávka byla přijata'],
  },
};
