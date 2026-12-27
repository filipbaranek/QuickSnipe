import { z } from 'zod';
import type { FieldDescriptor } from '../../core/adapter';
import { POLL_MIN_SEC } from '../../core/scheduler';
import { zaraTexts } from './selectors';

export const ZARA_DEFAULT_BASE_URL = 'https://www.zara.com/sk/sk/';
const BASE_URL_RE = /^https:\/\/www\.zara\.com\/[a-z]{2}\/[a-z]{2}\/$/;

const withSlash = (s: string) => (s.endsWith('/') ? s : `${s}/`);
const optionalUrl = z.union([z.literal(''), z.url({ protocol: /^https$/ })]);

export const ZaraSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  /** Region + language root, e.g. https://www.zara.com/sk/sk/ (Slovakia, Slovak). */
  baseUrl: z
    .string()
    .trim()
    .transform(withSlash)
    .pipe(z.string().regex(BASE_URL_RE, 'must look like https://www.zara.com/sk/sk/'))
    .default(ZARA_DEFAULT_BASE_URL),
  /** Product used by the site checks: ideally a basic item that's always in stock. */
  referenceProductUrl: optionalUrl.default(''),
  referenceSize: z.string().trim().default(''),
  delivery: z
    .object({
      method: z.enum(['home', 'store', 'pickupPoint']).default('home'),
      optionLabel: z.string().trim().default(''),
    })
    .prefault({}),
  addressHint: z.string().trim().default(''),
  cardLast4: z.union([z.literal(''), z.string().regex(/^\d{4}$/, '4 digits')]).default(''),
  useCvvFromVault: z.boolean().default(false),
  /** Use Zara's internal JSON for stock checks (turn on once the API check passes). */
  useStockApi: z.boolean().default(false),
  pollIntervalSecOverride: z.int().min(POLL_MIN_SEC).max(3600).optional(),
  /** Extra/replacement visible words per text key (merged over the built-in list). */
  texts: z.record(z.string(), z.array(z.string().trim().min(1))).default({}),
});
export type ZaraSettings = z.infer<typeof ZaraSettingsSchema>;

export const ZARA_FIELDS: readonly FieldDescriptor[] = [
  { path: 'enabled', label: 'Enabled', kind: 'boolean' },
  {
    path: 'baseUrl',
    label: 'Region URL',
    kind: 'url',
    placeholder: ZARA_DEFAULT_BASE_URL,
    help: 'Your Zara country + language root. The language also selects the button words used for checks.',
  },
  {
    path: 'referenceProductUrl',
    label: 'Reference product (site check)',
    kind: 'url',
    help: 'A basic product that is always in stock, used by the site compatibility check.',
  },
  { path: 'referenceSize', label: 'Reference size', kind: 'text', placeholder: 'M' },
  {
    path: 'delivery.method',
    label: 'Delivery method',
    kind: 'select',
    options: [
      { value: 'home', label: 'Home delivery' },
      { value: 'store', label: 'Store pickup' },
      { value: 'pickupPoint', label: 'Pickup point' },
    ],
  },
  {
    path: 'delivery.optionLabel',
    label: 'Delivery option label',
    kind: 'text',
    help: 'Optional, e.g. "Standard".',
  },
  {
    path: 'addressHint',
    label: 'Saved address hint',
    kind: 'text',
    help: 'Part of the saved address name/street to pick; empty = Zara default.',
  },
  {
    path: 'cardLast4',
    label: 'Saved card (last 4 digits)',
    kind: 'text',
    help: 'Empty = Zara default card.',
  },
  { path: 'useCvvFromVault', label: 'Fill CVV from vault if asked', kind: 'boolean' },
  {
    path: 'useStockApi',
    label: 'Use JSON stock endpoint',
    kind: 'boolean',
    help: 'Experimental: enable after the API check passes. Falls back to the page if it fails.',
  },
  { path: 'pollIntervalSecOverride', label: 'Poll interval override (s)', kind: 'number' },
  {
    path: 'texts',
    label: 'Text overrides',
    kind: 'wordMap',
    placeholder: 'addToCart: Pridať, Kúpiť',
    help: 'Advanced: extra button words, one "key: word, word" per line.',
  },
];

/** Site language from the base URL ("…/sk/sk/" → "sk", "…/sk/en/" → "en"). */
export function zaraLang(s: ZaraSettings): string {
  return /\/[a-z]{2}\/([a-z]{2})\/$/.exec(s.baseUrl)?.[1] ?? 'en';
}

/** Built-in words for the site language (English as fallback), with user overrides on top. */
export function effectiveTexts(s: ZaraSettings): Record<string, string[]> {
  const base = zaraTexts[zaraLang(s)] ?? zaraTexts.en ?? {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(base)) out[k] = [...v, ...(zaraTexts.en?.[k] ?? [])];
  for (const [k, v] of Object.entries(s.texts)) out[k] = [...v, ...(out[k] ?? [])];
  return out;
}
