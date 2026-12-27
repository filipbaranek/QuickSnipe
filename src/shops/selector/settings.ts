// The settings every shop has. A shop adds its own by spreading these (see zara/settings.ts).

import { z } from 'zod';
import type { FieldDescriptor } from '../../core/adapter';
import type { FlowContext } from '../../core/flow';
import { POLL_MIN_SEC } from '../../core/scheduler';

const optionalUrl = z.union([z.literal(''), z.url({ protocol: /^https$/ })]);

export const commonShape = {
  enabled: z.boolean().default(true),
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
  pollIntervalSecOverride: z.int().min(POLL_MIN_SEC).max(3600).optional(),
  /** Extra visible words per text key (tried before the built-in ones). */
  texts: z.record(z.string(), z.array(z.string().trim().min(1))).default({}),
};

/** Shop root address, normalized to end with "/". */
export const baseUrlSchema = (pattern: RegExp, example: string) =>
  z
    .string()
    .trim()
    .transform((s) => (s.endsWith('/') ? s : `${s}/`))
    .pipe(z.string().regex(pattern, `must look like ${example}`))
    .default(example);

export const SelectorShopSettingsSchema = z.object(commonShape);
export type CommonShopSettings = z.infer<typeof SelectorShopSettingsSchema>;

export const commonFields = {
  enabled: { path: 'enabled', label: 'Enabled', kind: 'boolean' },
  reference: [
    {
      path: 'referenceProductUrl',
      label: 'Reference product (site check)',
      kind: 'url',
      help: 'A basic product that is always in stock, used by the site compatibility check.',
    },
    { path: 'referenceSize', label: 'Reference size', kind: 'text', placeholder: 'M' },
  ],
  checkout: [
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
      help: "Part of the saved address name/street to pick; empty = the shop's default.",
    },
    {
      path: 'cardLast4',
      label: 'Saved card (last 4 digits)',
      kind: 'text',
      help: "Empty = the shop's default card.",
    },
    { path: 'useCvvFromVault', label: 'Fill CVV from vault if asked', kind: 'boolean' },
  ],
  advanced: [
    { path: 'pollIntervalSecOverride', label: 'Poll interval override (s)', kind: 'number' },
    {
      path: 'texts',
      label: 'Text overrides',
      kind: 'wordMap',
      placeholder: 'addToCart: Pridať, Kúpiť',
      help: 'Advanced: extra button words, one "key: word, word" per line.',
    },
  ],
} as const satisfies Record<string, FieldDescriptor | readonly FieldDescriptor[]>;

export const commonCheckoutPrefs = (s: CommonShopSettings): FlowContext['checkout'] => ({
  delivery: { method: s.delivery.method, optionLabel: s.delivery.optionLabel || undefined },
  addressHint: s.addressHint || undefined,
  cardLast4: s.cardLast4 || undefined,
  useCvv: s.useCvvFromVault,
});

/** Built-in words with the user's overrides in front. */
export function mergeTexts(
  base: Readonly<Record<string, readonly string[]>>,
  overrides: CommonShopSettings['texts'],
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(base)) out[k] = [...v];
  for (const [k, v] of Object.entries(overrides)) out[k] = [...v, ...(out[k] ?? [])];
  return out;
}
