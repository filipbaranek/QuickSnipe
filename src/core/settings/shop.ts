import type { z } from 'zod';
import type { Settings } from './schema';
import { summarizeZodError } from './load';

export interface ShopSettingsRead<S> {
  value: S;
  warning?: string | undefined;
}

/**
 * Reads one shop's section with that shop's schema. The schema must supply defaults for every
 * field (so `schema.parse({})` works); invalid stored data falls back to those defaults.
 */
export function readShopSettings<S>(
  settings: Settings,
  shopId: string,
  schema: z.ZodType<S>,
): ShopSettingsRead<S> {
  const parsed = schema.safeParse(settings.shops[shopId] ?? {});
  if (parsed.success) return { value: parsed.data };
  return {
    value: schema.parse({}),
    warning: `${shopId} settings invalid (${summarizeZodError(parsed.error)}); using defaults.`,
  };
}

/** Returns new Settings with the shop's section replaced (validated first; throws if invalid). */
export function writeShopSettings<S>(
  settings: Settings,
  shopId: string,
  schema: z.ZodType<S>,
  value: unknown,
): Settings {
  const valid = schema.parse(value);
  return { ...settings, shops: { ...settings.shops, [shopId]: valid } };
}
