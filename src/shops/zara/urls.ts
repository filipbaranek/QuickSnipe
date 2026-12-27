import type { PageKind, ProductRef } from '../../core/types';
import { zaraUrls } from './selectors';

export const isZaraUrl = (url: URL) => url.protocol === 'https:' && url.hostname === 'www.zara.com';

/** Path after "/<country>/<lang>/", e.g. "shop/cart" or "linen-shirt-p01234567.html". */
export function zaraSubPath(url: URL): string {
  return url.pathname.replace(/^\/[a-z]{2}\/[a-z]{2}\//, '').replace(/^\//, '');
}

export function classifyZaraUrl(url: URL): PageKind {
  if (!isZaraUrl(url)) return 'unknown';
  const p = zaraSubPath(url);
  const u = zaraUrls;
  if (u.product.test(p)) return 'product';
  if (u.cart.test(p)) return 'cart';
  if (u.login.test(p)) return 'login';
  if (u.checkout.test(p) || p.startsWith('shop/checkout')) {
    if (u.confirmation.test(p)) return 'order-confirmation';
    if (u.checkoutAddress.test(p)) return 'checkout-address';
    if (u.checkoutDelivery.test(p)) return 'checkout-delivery';
    if (u.checkoutPayment.test(p)) return 'checkout-payment';
    if (u.checkoutReview.test(p)) return 'checkout-review';
    return 'checkout'; // the driver tells the step from the page content
  }
  if (u.confirmation.test(p)) return 'order-confirmation';
  return 'unknown';
}

/** "…/linen-shirt-p01234567.html?v1=364090443" → { productId: "01234567", colorId: "364090443" } */
export function parseZaraProductRef(url: URL): ProductRef | null {
  if (!isZaraUrl(url)) return null;
  const m = /-p(\d{6,})\.html$/.exec(url.pathname);
  if (!m?.[1]) return null;
  const v1 = url.searchParams.get('v1');
  return { productId: m[1], colorId: v1 && /^\d+$/.test(v1) ? v1 : undefined };
}

/** "linen-blend-shirt-p01234567.html" → "Linen blend shirt" */
export function zaraLabelFromUrl(url: URL): string {
  const slug = /\/([^/]+)-p\d{6,}\.html$/.exec(url.pathname)?.[1] ?? 'Zara product';
  const words = decodeURIComponent(slug).replace(/-/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
