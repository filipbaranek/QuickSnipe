import type { ShopAdapter } from '../../core/adapter';
import { createZaraStockApi } from './api';
import { ZaraPageDriver } from './driver';
import { zaraSelectors } from './selectors';
import { effectiveTexts, ZARA_FIELDS, ZaraSettingsSchema, type ZaraSettings } from './settings';
import { classifyZaraUrl, isZaraUrl, parseZaraProductRef, zaraLabelFromUrl } from './urls';

export const zaraAdapter: ShopAdapter<ZaraSettings> = {
  id: 'zara',
  displayName: 'Zara',
  hostPatterns: ['https://www.zara.com/*'],
  settings: { schema: ZaraSettingsSchema, fields: ZARA_FIELDS },
  selectors: zaraSelectors,

  isEnabled: (s) => s.enabled,
  matches: isZaraUrl,
  classifyUrl: (url) => classifyZaraUrl(url),
  parseProductRef: parseZaraProductRef,
  cartUrl: (s) => new URL('shop/cart', s.baseUrl).href,
  labelFromUrl: zaraLabelFromUrl,
  referenceProduct: (s) =>
    s.referenceProductUrl && parseZaraProductRef(new URL(s.referenceProductUrl))
      ? { url: s.referenceProductUrl, size: s.referenceSize }
      : null,
  checkoutPrefs: (s) => ({
    delivery: { method: s.delivery.method, optionLabel: s.delivery.optionLabel || undefined },
    addressHint: s.addressHint || undefined,
    cardLast4: s.cardLast4 || undefined,
    useCvv: s.useCvvFromVault,
  }),
  localeTexts: effectiveTexts,
  pollIntervalOverrideSec: (s) => s.pollIntervalSecOverride,
  useStockApi: (s) => s.useStockApi,

  stockApi: createZaraStockApi(),
  createDriver: (doc, s, ctx) => new ZaraPageDriver(doc, s, ctx),
};
