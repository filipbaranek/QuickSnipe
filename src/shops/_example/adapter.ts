// EXAMPLE, not registered: copy this folder to add a simple shop (README, "Adding a shop").
// The shop is made up; tests/unit/selector-adapter.test.ts runs a purchase against it.

import { createSelectorAdapter } from '../selector/adapter';

export const exampleAdapter = createSelectorAdapter({
  id: 'example', // never change it later: settings and watch items are stored under it
  displayName: 'Example Shop',
  host: 'shop.example',
  urls: {
    product: /^\/p\/(?<id>\d+)/, // https://shop.example/p/123-t-shirt?variant=9
    cart: /^\/cart$/,
    checkout: /^\/checkout/,
    confirmation: /^\/checkout\/thank-you/,
    login: /^\/login/,
  },
  colorParam: 'variant',
  cartPath: '/cart',
  selectors: {
    version: 1, // bump on every change: it makes the site check run again
    lastVerified: '0000-00-00',
    verifiedOn: 'none',
    status: 'UNVERIFIED',
    pages: {
      product: {
        name: {
          description: 'product name',
          stable: true,
          css: ['[data-testid="product-name"]', 'main h1'], // best candidate first
          expect: { count: 'one', visible: true, looksLike: 'nonEmpty' },
        },
        price: {
          description: 'current price',
          stable: true,
          css: ['[data-testid="price"]', '.price'],
          expect: { visible: true, looksLike: 'price' },
        },
        sizeOption: {
          description: 'sizes (options of a drop-down)',
          css: ['select[name="size"] option:not([value=""])'],
          expect: { count: 'oneOrMore', looksLike: 'size' },
        },
        addToCart: {
          description: 'add-to-cart button',
          css: ['button[name="add"]', 'main button'],
          textKey: 'addToCart',
          expect: { count: 'one', visible: true, textKey: 'addToCart' },
        },
        cartCount: { description: 'cart counter', css: ['.cart-count'], optional: true },
      },
      cart: {
        line: { description: 'cart line', css: ['.cart-line'], optional: true },
        lineLink: {
          description: 'product link',
          css: ['a[href*="/p/"]'],
          within: 'line',
          optional: true,
        },
        lineSize: { description: 'size', css: ['.size'], within: 'line', optional: true },
        lineQuantity: {
          description: 'quantity',
          css: ['input[name="qty"]'],
          within: 'line',
          optional: true,
        },
        lineRemove: {
          description: 'remove',
          css: ['button'],
          textKey: 'remove',
          within: 'line',
          optional: true,
        },
        emptyText: {
          description: 'empty cart',
          css: ['main p'],
          textKey: 'cartEmpty',
          optional: true,
        },
        continue: {
          description: 'to checkout',
          css: ['a.checkout, button.checkout'],
          textKey: 'continue',
          notTextKey: 'continueShopping',
          expect: { count: 'one', visible: true },
        },
      },
      checkout: {
        addressSection: { description: 'saved address', css: ['.address'], optional: true },
        paymentOption: { description: 'saved cards', css: ['.cards label'], optional: true },
        placeOrder: {
          description: 'FINAL order button',
          css: ['button[type="submit"]'],
          textKey: 'placeOrder',
          optional: true,
          expect: { count: 'one', visible: true, textKey: 'placeOrder' },
        },
      },
    },
  },
  texts: {
    addToCart: ['Do košíka', 'Add to cart'],
    remove: ['Odstrániť', 'Remove'],
    cartEmpty: ['Košík je prázdny', 'Your cart is empty'],
    continue: ['Pokračovať', 'Checkout'],
    continueShopping: ['Pokračovať v nákupe', 'Continue shopping'],
    // Be specific: this decides which button counts as "pay". Never a bare "Zaplatiť".
    placeOrder: ['Objednať s povinnosťou platby', 'Place order'],
  },
});
