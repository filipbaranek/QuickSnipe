// @vitest-environment happy-dom
// The generic adapter, run against the made-up shop from src/shops/_example.
import { beforeEach, describe, expect, it } from 'vitest';
import { Logger } from '../../src/core/log';
import { Redactor } from '../../src/core/redact';
import { checkSelectors } from '../../src/dom/check';
import { exampleAdapter as shop } from '../../src/shops/_example/adapter';
import { SHOPS } from '../../src/shops/registry';

const ORIGIN = 'https://shop.example';
const PRODUCT = `${ORIGIN}/p/123-t-shirt?variant=9`;
const settings = shop.settings.schema.parse({});
const log = new Logger({ scope: 't', sinks: [], redactor: new Redactor(), level: () => 'error' });

function mount(url: string, html: string) {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);
  document.body.innerHTML = html;
  return shop.createDriver(document, settings, { log, stepTimeoutMs: 300 });
}
const el = <T extends Element>(css: string) => document.querySelector(css) as unknown as T;

const mountProduct = () => {
  const d = mount(
    PRODUCT,
    `<header><span class="cart-count">0</span></header>
     <main><h1>Tričko</h1><span class="price">12,90 €</span>
       <select name="size"><option value="">Vyberte</option><option value="s" disabled>S</option>
         <option value="m">M</option></select>
       <button name="add">Do košíka</button></main>`,
  );
  el<HTMLButtonElement>('button').addEventListener('click', () => {
    if (el<HTMLSelectElement>('select').value) el('.cart-count').textContent = '1';
  });
  return d;
};

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('createSelectorAdapter', () => {
  it('addresses: page kinds, product and variant', () => {
    const kind = (p: string) => shop.classifyUrl(new URL(p, ORIGIN), settings);
    expect(kind('/p/123-t-shirt')).toBe('product');
    expect(kind('/cart')).toBe('cart');
    expect(kind('/checkout/step-2')).toBe('checkout');
    expect(kind('/checkout/thank-you')).toBe('order-confirmation');
    expect(kind('/login')).toBe('login');
    expect(kind('/about')).toBe('unknown');
    expect(shop.parseProductRef(new URL(PRODUCT))).toEqual({ productId: '123', colorId: '9' });
    expect(shop.parseProductRef(new URL('https://other.example/p/123'))).toBeNull();
    expect(shop.cartUrl(settings)).toBe(`${ORIGIN}/cart`);
    expect(shop.labelFromUrl(new URL(PRODUCT))).toBe('123 t shirt');
  });

  it('product page with a <select> of sizes: read, choose, add', async () => {
    const d = mountProduct();
    expect((await d.getProductInfo()).price).toEqual({ amount: 12.9, currency: 'EUR' });
    const sizes = await d.getSizes();
    expect(sizes.map((s) => [s.label, s.available])).toEqual([
      ['S', false],
      ['M', true],
    ]);
    await expect(d.selectSize('S')).rejects.toThrow('unavailable');
    await d.selectSize('M');
    expect(el<HTMLSelectElement>('select').value).toBe('m');
    await d.addToCart();
    expect(el('.cart-count').textContent).toBe('1');
  });

  it('cart: reads lines, removes ours', async () => {
    const d = mount(
      `${ORIGIN}/cart`,
      `<main><div class="cart-line"><a href="/p/123-t-shirt?variant=9">Tričko</a>
         <span class="size">M</span><input name="qty" value="2"><button>Odstrániť</button></div>
         <button class="checkout">Pokračovať</button></main>`,
    );
    const ref = { productId: '123', colorId: '9' };
    expect(await d.readCart()).toMatchObject([{ ref, size: 'M', quantity: 2 }]);
    el('.cart-line button').addEventListener('click', () => {
      el('main').innerHTML = '<p>Košík je prázdny</p>';
    });
    await d.removeFromCart({ ref, size: 'M' });
    expect(await d.readCart()).toEqual([]);
  });

  it('checkout: saved card, final button; steps the shop does not have are "not applicable"', async () => {
    const d = mount(
      `${ORIGIN}/checkout`,
      `<main><div class="address">x</div><div class="cards">
         <label><input type="radio" name="c" checked> Visa •••• 4242</label></div>
         <button type="submit">Objednať s povinnosťou platby</button></main>`,
    );
    expect(await d.detectPage()).toBe('checkout-review');
    expect((await d.confirmAddress()).status).toBe('done');
    expect((await d.selectDelivery({ method: 'home' })).status).toBe('notApplicable');
    expect((await d.selectSavedCard('4242')).status).toBe('done');
    expect((await d.fillCvvIfRequested(() => Promise.resolve('1'))).status).toBe('notApplicable');
    expect(await d.locatePlaceOrder()).toBe(el('button'));
    await expect(d.continueCheckout()).rejects.toThrow(); // never falls back to the pay button
  });

  it('works with the site check, and is not shipped', () => {
    mountProduct();
    const page = shop.selectors.pages.product;
    if (!page) throw new Error('no product page');
    const results = checkSelectors('product', page, document, shop.localeTexts(settings), {
      mask: false,
      keys: () => true,
    });
    expect(results.filter((r) => r.status === 'fail')).toEqual([]);
    expect(SHOPS.some((s) => s.id === shop.id)).toBe(false);
  });
});
