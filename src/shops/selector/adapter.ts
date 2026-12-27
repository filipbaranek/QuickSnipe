// SelectorAdapter: a complete ShopAdapter made from one config object, for shops whose pages
// need no special handling. See ../_example/adapter.ts for a commented example.

import type { ShopAdapter } from '../../core/adapter';
import type { PageKind, ProductRef } from '../../core/types';
import { SelectorDriver } from './driver';
import type { SizeState, StandardManifest } from './keys';
import {
  commonCheckoutPrefs,
  commonFields,
  mergeTexts,
  SelectorShopSettingsSchema,
  type CommonShopSettings,
} from './settings';

export interface SelectorShopConfig {
  id: string;
  displayName: string;
  /** Host name, e.g. "www.example-shop.sk". Also add it to static/manifest.json. */
  host: string;
  /** Matched against the path ("/product/123"). */
  urls: {
    /** Needs a named group `id`; an optional group `color` identifies the variant. */
    product: RegExp;
    cart: RegExp;
    checkout: RegExp;
    confirmation: RegExp;
    login?: RegExp;
  };
  /** Query parameter that identifies the colour/variant, if it isn't in the path. */
  colorParam?: string;
  cartPath: string;
  selectors: StandardManifest;
  sizeState?: SizeState;
  /** Visible words per text key: addToCart, notifyMe, continue, continueShopping, remove,
   *  cartEmpty, placeOrder, deliveryHome, deliveryStore, deliveryPickupPoint, orderConfirmed.
   *  Matching ignores case and accents and is by prefix. */
  texts: Readonly<Record<string, readonly string[]>>;
}

export function createSelectorAdapter(c: SelectorShopConfig): ShopAdapter<CommonShopSettings> {
  const matches = (url: URL) => url.protocol === 'https:' && url.hostname === c.host;

  const parseProductRef = (url: URL): ProductRef | null => {
    const g = matches(url) ? c.urls.product.exec(url.pathname)?.groups : undefined;
    if (!g?.id) return null;
    const color = g.color ?? (c.colorParam ? url.searchParams.get(c.colorParam) : null);
    return { productId: g.id, colorId: color || undefined };
  };

  const classifyUrl = (url: URL): PageKind => {
    if (!matches(url)) return 'unknown';
    const p = url.pathname;
    // Confirmation first: its address often starts like a checkout page.
    if (c.urls.confirmation.test(p)) return 'order-confirmation';
    if (c.urls.login?.test(p)) return 'login';
    if (c.urls.cart.test(p)) return 'cart';
    if (c.urls.checkout.test(p)) return 'checkout'; // the driver finds the step from the content
    return parseProductRef(url) ? 'product' : 'unknown';
  };

  const localeTexts = (s: CommonShopSettings) => mergeTexts(c.texts, s.texts);

  return {
    id: c.id,
    displayName: c.displayName,
    hostPatterns: [`https://${c.host}/*`],
    settings: {
      schema: SelectorShopSettingsSchema,
      fields: [
        commonFields.enabled,
        ...commonFields.reference,
        ...commonFields.checkout,
        ...commonFields.advanced,
      ],
    },
    selectors: c.selectors,

    isEnabled: (s) => s.enabled,
    matches,
    classifyUrl,
    parseProductRef,
    cartUrl: () => new URL(c.cartPath, `https://${c.host}`).href,
    referenceProduct: (s) =>
      s.referenceProductUrl && parseProductRef(new URL(s.referenceProductUrl))
        ? { url: s.referenceProductUrl, size: s.referenceSize }
        : null,
    labelFromUrl: (url) => {
      const last = url.pathname.split('/').filter(Boolean).pop() ?? c.displayName;
      const words = decodeURIComponent(last)
        .replace(/\.\w+$/, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      return words.charAt(0).toUpperCase() + words.slice(1);
    },
    checkoutPrefs: commonCheckoutPrefs,
    localeTexts,
    pollIntervalOverrideSec: (s) => s.pollIntervalSecOverride,
    useStockApi: () => false,
    createDriver: (doc, s, ctx) =>
      new SelectorDriver(
        doc,
        {
          shopName: c.displayName,
          selectors: c.selectors,
          sizeState: c.sizeState ?? { outOfStock: [], lowStock: [] },
          texts: localeTexts(s),
          classifyUrl,
          parseProductRef,
        },
        ctx,
      ),
  };
}
