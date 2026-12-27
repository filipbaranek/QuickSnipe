// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { checkSelectors, siteFingerprint } from '../../src/dom/check';
import type { PageGroup } from '../../src/core/selectors';
import { zaraAdapter } from '../../src/shops/zara/adapter';
import { ZaraSettingsSchema } from '../../src/shops/zara/settings';
import { mountZaraCheckout, mountZaraProduct } from '../helpers/zara-fixture';

const texts = zaraAdapter.localeTexts(ZaraSettingsSchema.parse({}));
const pageOf = (group: PageGroup) => {
  const p = zaraAdapter.selectors.pages[group];
  if (!p) throw new Error('no page');
  return p;
};
const check = (group: PageGroup, mask: boolean) =>
  checkSelectors(group, pageOf(group), document, texts, { mask, keys: () => true });
const byId = (group: PageGroup, mask = false) =>
  Object.fromEntries(check(group, mask).map((r) => [r.id, r]));

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('checkSelectors', () => {
  it('product page: the needed selectors are usable', () => {
    mountZaraProduct('inline');
    const res = byId('product');
    for (const id of ['product.name', 'product.price', 'product.addToCart']) {
      expect(['pass', 'warn'], `${id}: ${res[id]?.message}`).toContain(res[id]?.status);
    }
  });

  it('missing element: fails with the surrounding HTML', () => {
    mountZaraProduct('inline');
    document.querySelectorAll('h1').forEach((h) => h.remove());
    const name = byId('product')['product.name'];
    expect(name).toMatchObject({ status: 'fail' });
    expect(name?.snippet).toContain('<');
  });

  it('checkout: results are masked and an entered CVV is never read', () => {
    mountZaraCheckout('payment');
    const cvv = document.createElement('input');
    cvv.setAttribute('autocomplete', 'cc-csc');
    cvv.value = '987';
    document.querySelector('main')?.append(cvv);
    const json = JSON.stringify(check('checkout', true));
    expect(byId('checkout', true)['checkout.cvvInput']?.status).toBe('pass');
    expect(json).not.toContain('987');
    expect(json).not.toContain('4242');
  });
});

it('siteFingerprint: stable selectors and script names, without query strings', () => {
  mountZaraProduct('inline');
  const s = document.createElement('script');
  s.setAttribute('src', 'https://static.example/app/main.abc123.js?token=secret');
  s.type = 'text/plain'; // never executed
  document.body.append(s);
  const fp = siteFingerprint(pageOf('product'), document, texts);
  expect(fp.bundles).toEqual(['main.abc123.js']);
  expect(Object.keys(fp.structure).sort()).toEqual(['name', 'price']);
  expect(fp.structure.name).toBeGreaterThanOrEqual(0);
});
