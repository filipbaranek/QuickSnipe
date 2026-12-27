import { z } from 'zod';
import type { FieldDescriptor } from '../../core/adapter';
import { baseUrlSchema, commonFields, commonShape, mergeTexts } from '../selector/settings';
import { zaraTexts } from './selectors';

export const ZARA_DEFAULT_BASE_URL = 'https://www.zara.com/sk/sk/';
const BASE_URL_RE = /^https:\/\/www\.zara\.com\/[a-z]{2}\/[a-z]{2}\/$/;

export const ZaraSettingsSchema = z.object({
  ...commonShape,
  /** Region + language root, e.g. https://www.zara.com/sk/sk/ (Slovakia, Slovak). */
  baseUrl: baseUrlSchema(BASE_URL_RE, ZARA_DEFAULT_BASE_URL),
  /** Use Zara's internal JSON for stock checks (turn on once the API check passes). */
  useStockApi: z.boolean().default(false),
});
export type ZaraSettings = z.infer<typeof ZaraSettingsSchema>;

export const ZARA_FIELDS: readonly FieldDescriptor[] = [
  commonFields.enabled,
  {
    path: 'baseUrl',
    label: 'Region URL',
    kind: 'url',
    placeholder: ZARA_DEFAULT_BASE_URL,
    help: 'Your Zara country + language root. The language also selects the button words used for checks.',
  },
  ...commonFields.reference,
  ...commonFields.checkout,
  {
    path: 'useStockApi',
    label: 'Use JSON stock endpoint',
    kind: 'boolean',
    help: 'Experimental: enable after the API check passes. Falls back to the page if it fails.',
  },
  ...commonFields.advanced,
];

/** Site language from the base URL ("…/sk/sk/" → "sk", "…/sk/en/" → "en"). */
export function zaraLang(s: ZaraSettings): string {
  return /\/[a-z]{2}\/([a-z]{2})\/$/.exec(s.baseUrl)?.[1] ?? 'en';
}

/** Built-in words for the site language (English as fallback), with user overrides on top. */
export function effectiveTexts(s: ZaraSettings): Record<string, string[]> {
  const base = zaraTexts[zaraLang(s)] ?? {};
  const words: Record<string, string[]> = {};
  for (const k of new Set([...Object.keys(base), ...Object.keys(zaraTexts.en ?? {})])) {
    words[k] = [...new Set([...(base[k] ?? []), ...(zaraTexts.en?.[k] ?? [])])];
  }
  return mergeTexts(words, s.texts);
}
