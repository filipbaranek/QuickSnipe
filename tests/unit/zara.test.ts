// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../../src/core/log';
import { Redactor } from '../../src/core/redact';
import { findAdapter, SHOPS } from '../../src/shops/registry';
import { createZaraStockApi, sizesFromJson, zaraApiUrl } from '../../src/shops/zara/api';
import { cardLast4Of, sizeFromLineText } from '../../src/shops/selector/driver';
import { ZaraPageDriver } from '../../src/shops/zara/driver';
import { effectiveTexts, ZaraSettingsSchema, zaraLang } from '../../src/shops/zara/settings';
import { classifyZaraUrl, parseZaraProductRef, zaraLabelFromUrl } from '../../src/shops/zara/urls';
import {
  mountZaraCart,
  mountZaraCheckout,
  mountZaraProduct,
  PRODUCT_URL,
} from '../helpers/zara-fixture';

const u = (s: string) => new URL(s);
const settings = (over: Record<string, unknown> = {}) => ZaraSettingsSchema.parse(over);
const log = new Logger({ scope: 't', sinks: [], redactor: new Redactor(), level: () => 'error' });
const driver = (stepTimeoutMs = 2000) =>
  new ZaraPageDriver(document, settings(), { log, stepTimeoutMs });

describe('Zara URLs', () => {
  it.each([
    ['https://www.zara.com/sk/sk/lnena-kosela-p01234567.html?v1=1', 'product'],
    ['https://www.zara.com/sk/sk/shop/cart', 'cart'],
    ['https://www.zara.com/cz/en/linen-shirt-p01234567.html?v1=1', 'product'],
    ['https://www.zara.com/cz/cs/shop/cart', 'cart'],
    ['https://www.zara.com/cz/en/logon', 'login'],
    ['https://www.zara.com/cz/en/shop/checkout/shipping', 'checkout-delivery'],
    ['https://www.zara.com/cz/en/shop/checkout/payment', 'checkout-payment'],
    ['https://www.zara.com/cz/en/shop/checkout/summary', 'checkout-review'],
    ['https://www.zara.com/cz/en/woman-new-in-l1180.html', 'unknown'],
    ['https://example.com/cz/en/x-p01234567.html', 'unknown'],
  ])('%s → %s', (url, kind) => expect(classifyZaraUrl(u(url))).toBe(kind));

  it('parses product id and colour (v1)', () => {
    expect(parseZaraProductRef(u(PRODUCT_URL))).toEqual({
      productId: '01234567',
      colorId: '364090443',
    });
    expect(parseZaraProductRef(u('https://www.zara.com/cz/en/x-p01234567.html'))).toEqual({
      productId: '01234567',
      colorId: undefined,
    });
    expect(parseZaraProductRef(u('https://www.zara.com/cz/en/shop/cart'))).toBeNull();
  });

  it('label from slug', () => {
    expect(zaraLabelFromUrl(u('https://www.zara.com/cz/en/linen-blend-shirt-p01234567.html'))).toBe(
      'Linen blend shirt',
    );
  });
});

describe('Zara settings', () => {
  it('defaults', () => {
    const s = settings();
    expect(s.baseUrl).toBe('https://www.zara.com/sk/sk/');
    expect(zaraLang(s)).toBe('sk');
    expect(s.useStockApi).toBe(false);
    expect(s.delivery.method).toBe('home');
  });
  it('normalizes and validates the region URL', () => {
    expect(settings({ baseUrl: 'https://www.zara.com/de/de' }).baseUrl).toBe(
      'https://www.zara.com/de/de/',
    );
    expect(() => settings({ baseUrl: 'https://evil.example/cz/en/' })).toThrow();
  });
  it('language selects the button words, overrides first, English as fallback', () => {
    const cs = settings({
      baseUrl: 'https://www.zara.com/cz/cs/',
      texts: { addToCart: ['Koupit'] },
    });
    expect(zaraLang(cs)).toBe('cs');
    expect(effectiveTexts(cs).addToCart?.slice(0, 2)).toEqual(['Koupit', 'Přidat']);
    expect(effectiveTexts(cs).addToCart).toContain('Add');
  });
  it('Slovak words, with English as fallback', () => {
    const t = effectiveTexts(settings());
    expect(t.addToCart?.[0]).toBe('Pridať');
    expect(t.continue).toEqual(expect.arrayContaining(['Pokračovať', 'Continue']));
    expect(t.continueShopping).toContain('Pokračovať v nákupe');
  });
});

describe('Zara stock API (unverified response shape)', () => {
  const body = {
    product: {
      id: 1,
      name: 'Shirt',
      detail: {
        colors: [
          {
            id: '800',
            productId: 364090443,
            sizes: [
              { name: 'S', availability: 'out_of_stock' },
              { name: 'M', availability: 'low_on_stock' },
            ],
          },
          { id: '250', productId: 999, sizes: [{ name: 'S', availability: 'in_stock' }] },
        ],
      },
    },
  };
  const ref = { productId: '01234567', colorId: '364090443' };

  it('builds the ajax URL', () => {
    expect(zaraApiUrl(PRODUCT_URL, ref)).toBe(
      'https://www.zara.com/sk/sk/lnena-kosela-p01234567.html?v1=364090443&ajax=true',
    );
  });
  it('extracts sizes of the right colour', () => {
    expect(sizesFromJson(body, ref)).toEqual({
      ok: true,
      value: [
        { label: 'S', available: false, lowStock: false },
        { label: 'M', available: true, lowStock: true },
      ],
    });
  });
  it('schema mismatch → error (caller falls back to the page)', () => {
    expect(sizesFromJson({ product: { id: 'x' } }, ref)).toMatchObject({
      ok: false,
      error: { kind: 'schema' },
    });
    expect(sizesFromJson(body, { ...ref, colorId: '1' })).toMatchObject({ ok: false });
  });
  it('HTTP errors are reported, not thrown', async () => {
    const api = createZaraStockApi(vi.fn(() => Promise.resolve(new Response('', { status: 403 }))));
    expect(await api.fetchStock({ url: PRODUCT_URL, ref }, settings())).toEqual({
      ok: false,
      error: { kind: 'http', status: 403 },
    });
  });
});

describe('ZaraPageDriver on a synthetic product page', () => {
  it('reads name and price', async () => {
    mountZaraProduct('inline');
    expect(await driver().getProductInfo()).toMatchObject({
      name: 'Ľanová košeľa',
      price: { amount: 29.95, currency: 'EUR' },
      ref: { productId: '01234567' },
    });
  });

  it('inline sizes: reads availability, selects, then clicks Add', async () => {
    const page = mountZaraProduct('inline');
    const d = driver();
    expect(await d.getSizes()).toEqual([
      { label: 'S', available: false, lowStock: undefined },
      { label: 'M', available: true, lowStock: undefined },
      { label: 'L', available: true, lowStock: true },
    ]);
    await d.selectSize('M');
    await d.addToCart();
    expect(page.cartCount()).toBe(1);
  });

  it('size selector UI: opens it via Add; the size click adds directly (no second Add)', async () => {
    const page = mountZaraProduct('selector');
    const d = driver();
    const sizes = await d.getSizes();
    expect(sizes.map((s) => s.label)).toEqual(['S', 'M', 'L']);
    await d.selectSize('L');
    await d.addToCart();
    expect(page.cartCount()).toBe(1);
  });

  it('refuses a sold-out size', async () => {
    mountZaraProduct('inline');
    await expect(driver().selectSize('S')).rejects.toThrow(/unavailable/);
  });

  it('getSizes with allowOpen=false does not click anything', async () => {
    mountZaraProduct('selector');
    await expect(driver().getSizes({ allowOpen: false })).rejects.toThrow(/not visible/);
    expect(document.getElementById('size-panel')?.hidden).toBe(true);
  });
});

describe('ZaraPageDriver on a synthetic cart page', () => {
  const OURS = { productId: '01234567', colorId: '364090443' };
  const target = { ref: OURS, size: 'M' };

  it('reads the lines: product + colour from the link, size, quantity', async () => {
    mountZaraCart([
      { productId: '01234567', colorId: '364090443', size: 'M', quantity: 1 },
      { productId: '05555555', colorId: '800', size: 'EU 42', quantity: 2 },
    ]);
    expect(await driver().readCart()).toEqual([
      { ref: OURS, size: 'M', quantity: 1, name: 'Produkt 01234567' },
      {
        ref: { productId: '05555555', colorId: '800' },
        size: 'EU 42',
        quantity: 2,
        name: 'Produkt 05555555',
      },
    ]);
  });

  it('empty cart → [] (not "unreadable")', async () => {
    mountZaraCart([]);
    expect(await driver().readCart()).toEqual([]);
  });

  it('unrecognized cart page → null', async () => {
    document.body.innerHTML = '<main><div>something else</div></main>';
    expect(await driver(300).readCart()).toBeNull();
  });

  it('setQuantity clicks + until reached, or until the shop stops accepting more', async () => {
    const page = mountZaraCart([{ ...OURS, size: 'M', quantity: 1 }], { maxQuantity: 3 });
    expect(await driver().setQuantity(target, 2)).toBe(2);
    expect(await driver().setQuantity(target, 5)).toBe(3); // + disabled at 3
    expect(await driver().setQuantity(target, 1)).toBe(1);
    expect(page.quantities()).toEqual([1]);
  });

  it('removeFromCart removes only our line', async () => {
    mountZaraCart([
      { productId: '05555555', colorId: '800', size: 'M', quantity: 1 },
      { ...OURS, size: 'M', quantity: 1 },
    ]);
    await driver().removeFromCart(target);
    expect((await driver().readCart())?.map((l) => l.ref?.productId)).toEqual(['05555555']);
  });

  it('goToCheckout clicks "Pokračovať", not "Pokračovať v nákupe"', async () => {
    const page = mountZaraCart([{ ...OURS, size: 'M', quantity: 1 }]);
    await driver().goToCheckout();
    expect(page.continued()).toBe(true);
  });

  it.each([
    ['M | ECRU', 'M'],
    ['ECRU | M', 'M'],
    ['Veľkosť: L', 'L'],
    ['Veľkosť XL', 'XL'],
    ['EU 42 · Čierna', 'EU 42'],
    ['Čierna', ''],
  ])('size from line text %j → %j', (text, size) => expect(sizeFromLineText(text)).toBe(size));
});

describe('ZaraPageDriver on synthetic checkout pages', () => {
  const chosen = () =>
    Array.from(document.querySelectorAll('[aria-checked="true"]')).map((e) => e.textContent);
  const cvv = (v: string | null) => () => Promise.resolve(v);

  it('page kind from the URL, or from the content for a single-page checkout', async () => {
    mountZaraCheckout('delivery');
    expect(await driver().detectPage()).toBe('checkout-delivery');
    mountZaraCheckout('delivery', { path: 'shop/checkout' });
    expect(await driver().detectPage()).toBe('checkout-delivery');
    mountZaraCheckout('payment', { path: 'shop/checkout' });
    expect(await driver().detectPage()).toBe('checkout-payment');
    mountZaraCheckout('summary', { path: 'shop/checkout' });
    expect(await driver().detectPage()).toBe('checkout-review');
    mountZaraCheckout('confirmation');
    expect(await driver().detectPage()).toBe('order-confirmation');
    mountZaraCheckout('confirmation', { path: 'some-new-thanks-page.html' });
    expect(await driver().detectPage()).toBe('order-confirmation');
  });

  it('delivery: picks the configured method (or a named option)', async () => {
    mountZaraCheckout('delivery');
    expect(await driver().selectDelivery({ method: 'home' })).toMatchObject({ status: 'done' });
    expect(chosen()).toContain('Doručenie domov · 3,95 EUR');
    expect(await driver().selectDelivery({ method: 'store' })).toMatchObject({ status: 'done' });
    expect(chosen()).toContain('Vyzdvihnutie v obchode · Zadarmo');
    expect(await driver().selectDelivery({ method: 'pickupPoint' })).toMatchObject({
      status: 'done',
    });
    expect(await driver().selectDelivery({ method: 'home', optionLabel: 'Express' })).toMatchObject(
      { status: 'failed' },
    );
  });

  it('address: default saved address, or the one matching the hint (hint never echoed)', async () => {
    mountZaraCheckout('delivery');
    expect(await driver().confirmAddress()).toMatchObject({ status: 'done' });
    expect(chosen()).toContain('Domov – Hlavná 1, Bratislava');
    expect(await driver().confirmAddress('dlhá 5')).toMatchObject({ status: 'done' });
    expect(chosen()).toContain('Práca – Dlhá 5, Košice');
    const miss = await driver().confirmAddress('Neexistujúca 9');
    expect(miss).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(miss)).not.toContain('Neexistujúca');
  });

  it('address: refuses to type an address', async () => {
    mountZaraCheckout('delivery', { addresses: [] });
    const r = await driver().confirmAddress();
    expect(r).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(r)).toContain('never types addresses');
  });

  it('payment: saved card by last 4 digits, else the selected/first saved card', async () => {
    mountZaraCheckout('payment');
    expect(await driver().selectSavedCard('9876')).toMatchObject({ status: 'done' });
    expect(chosen()).toEqual(['Mastercard •••• 9876']);
    mountZaraCheckout('payment');
    expect(await driver().selectSavedCard()).toMatchObject({ status: 'done' });
    expect(chosen()).toEqual(['Visa •••• 1234']);
    expect(await driver().selectSavedCard('5555')).toMatchObject({ status: 'failed' });
  });

  it('payment: no saved card → fails (never types card numbers)', async () => {
    mountZaraCheckout('payment', { payments: ['Platobná karta', 'PayPal'] });
    const r = await driver().selectSavedCard();
    expect(r).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(r)).toContain('never types card numbers');
  });

  it('summary: the shown card counts as done; other tasks are not applicable', async () => {
    mountZaraCheckout('summary');
    const d = driver();
    expect(await d.selectSavedCard('1234')).toMatchObject({ status: 'done' });
    expect(await d.selectDelivery({ method: 'home' })).toEqual({ status: 'notApplicable' });
    expect(await d.fillCvvIfRequested(cvv('999'))).toEqual({ status: 'notApplicable' });
  });

  it('CVV: filled from the vault only when the page asks; locked vault → fails', async () => {
    mountZaraCheckout('summary', { cvv: true });
    expect(await driver().fillCvvIfRequested(cvv(null))).toMatchObject({ status: 'failed' });
    expect(await driver().fillCvvIfRequested(cvv('999'))).toMatchObject({ status: 'done' });
    expect(document.querySelector<HTMLInputElement>('input[name="cvv"]')?.value).toBe('999');
  });

  it('continue clicks "Pokračovať"; the pay button is found but never clicked by continue', async () => {
    const delivery = mountZaraCheckout('delivery');
    expect(await driver().locatePlaceOrder()).toBeNull();
    await driver().continueCheckout();
    expect(delivery.clicked).toEqual(['Pokračovať']);

    const summary = mountZaraCheckout('summary');
    expect((await driver().locatePlaceOrder())?.textContent).toBe('Autorizovať platbu');
    await expect(driver(300).continueCheckout()).rejects.toThrow(/Continue/);
    expect(summary.clicked).toEqual([]);
  });

  it('refuses a "continue" button that looks like paying', async () => {
    const page = mountZaraCheckout('delivery', {
      continueLabel: 'Pokračovať – zaplatiť 29,95 EUR',
    });
    await expect(driver().continueCheckout()).rejects.toThrow(/looks like the pay button/);
    expect(page.clicked).toEqual([]);
  });

  it('placeOrder clicks the final button', async () => {
    const page = mountZaraCheckout('summary');
    await driver().placeOrder();
    expect(page.clicked).toEqual(['Autorizovať platbu']);
  });

  it.each([
    ['Visa •••• 1234', '1234'],
    ['Mastercard **** 9876 (exp. 12/28)', '9876'],
    ['Karta končiaca na 4321', '4321'],
    ['Platobná karta', null],
    ['Objednávka 123456', null],
  ])('card last 4 of %j → %j', (text, last4) => expect(cardLast4Of(text)).toBe(last4));
});

describe('registry', () => {
  it('finds Zara by URL', () => {
    expect(findAdapter(PRODUCT_URL)?.id).toBe('zara');
    expect(findAdapter('https://example.com/')).toBeUndefined();
    expect(findAdapter('not a url')).toBeUndefined();
  });

  it('every adapter host is covered by the manifest permissions and content-script matches', () => {
    const m = JSON.parse(readFileSync('static/manifest.json', 'utf8')) as {
      host_permissions: string[];
      content_scripts: { matches: string[] }[];
    };
    const matches = m.content_scripts.flatMap((c) => c.matches);
    for (const a of SHOPS) {
      for (const h of a.hostPatterns) {
        expect(m.host_permissions).toContain(h);
        expect(matches).toContain(h);
      }
    }
  });
});
