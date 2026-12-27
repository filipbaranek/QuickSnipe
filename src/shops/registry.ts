// Shop registry: picks the adapter for a URL. To add a shop, implement ShopAdapter (or use the
// generic SelectorAdapter), add it here, and add its host to the manifest's host_permissions.

import type { AnyShopAdapter } from '../core/adapter';
import { readShopSettings } from '../core/settings/shop';
import type { Settings } from '../core/settings/schema';
import { zaraAdapter } from './zara/adapter';

export const SHOPS: readonly AnyShopAdapter[] = [zaraAdapter];

export function findAdapter(url: string | URL): AnyShopAdapter | undefined {
  let u: URL;
  try {
    u = typeof url === 'string' ? new URL(url) : url;
  } catch {
    return undefined;
  }
  return SHOPS.find((a) => a.matches(u));
}

export function getAdapter(id: string): AnyShopAdapter | undefined {
  return SHOPS.find((a) => a.id === id);
}

/** The adapter's settings section, validated with its own schema (defaults if invalid). */
export function shopSettingsOf(adapter: AnyShopAdapter, settings: Settings): unknown {
  return readShopSettings(settings, adapter.id, adapter.settings.schema).value;
}
