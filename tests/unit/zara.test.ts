// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { Logger } from '../../src/core/log';
import { Redactor } from '../../src/core/redact';
import { findAdapter, SHOPS } from '../../src/shops/registry';
import { createZaraStockApi, sizesFromJson, zaraApiUrl } from '../../src/shops/zara/api';
import { ZaraPageDriver } from '../../src/shops/zara/driver';
import { effectiveTexts, ZaraSettingsSchema, zaraLang } from '../../src/shops/zara/settings';
import { classifyZaraUrl, parseZaraProductRef, zaraLabelFromUrl } from '../../src/shops/zara/urls';
import { mountZaraProduct, PRODUCT_URL } from '../helpers/zara-fixture';

const u = (s: string) => new URL(s);
const settings = (over: Record<string, unknown> = {}) => ZaraSettingsSchema.parse(over);
const log = new Logger({ scope: 't', sinks: [], redactor: new Redactor(), level: () => 'error' });
const driver = () => new ZaraPageDriver(document, settings(), { log, stepTimeoutMs: 2000 });

describe('Zara URLs', () => {
  it.each([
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
    expect(s.baseUrl).toBe('https://www.zara.com/cz/en/');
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
      'https://www.zara.com/cz/en/linen-shirt-p01234567.html?v1=364090443&ajax=true',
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
      name: 'Linen shirt',
      price: { amount: 1299, currency: 'CZK' },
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
