// What the popup and options page (and the qs console) can ask for. Pages never write settings
// themselves: everything goes through SettingsRepo's lock here, so an open options page can't
// overwrite something the background just changed (e.g. an item switched off after its order).

import type { ItemInput } from '../core/messages';
import { GENERAL_FIELDS, setPath } from '../core/settings/fields';
import { summarizeZodError } from '../core/settings/load';
import { GeneralSettingsSchema, WatchItemSchema, type WatchItem } from '../core/settings/schema';
import { findAdapter, getAdapter } from '../shops/registry';
import { settingsRepo } from './services';

/** Sets one field of the general settings (scope "general") or of a shop's section. */
export async function setField(scope: string, path: string, value: unknown): Promise<void> {
  const adapter = scope === 'general' ? undefined : getAdapter(scope);
  const fields = scope === 'general' ? GENERAL_FIELDS : adapter?.settings.fields;
  if (!fields?.some((f) => f.path === path)) throw new Error(`unknown setting ${scope}.${path}`);
  await settingsRepo.update((s) => {
    const current = adapter ? s.shops[adapter.id] : s.general;
    const schema = adapter ? adapter.settings.schema : GeneralSettingsSchema;
    const parsed = schema.safeParse(setPath(current, path, value));
    if (!parsed.success) throw new Error(summarizeZodError(parsed.error));
    return adapter
      ? { ...s, shops: { ...s.shops, [adapter.id]: parsed.data } }
      : { ...s, general: GeneralSettingsSchema.parse(parsed.data) };
  });
}

/** Adds an item, or replaces the one with the same id. */
export async function saveItem(input: ItemInput): Promise<WatchItem> {
  const adapter = findAdapter(input.url);
  if (!adapter) throw new Error('This shop is not supported.');
  const url = new URL(input.url);
  const product = adapter.parseProductRef(url);
  if (!product) throw new Error('This is not a product page address.');
  let saved: WatchItem | undefined;
  await settingsRepo.update((s) => {
    const old = s.watchList.find((i) => i.id === input.id);
    const parsed = WatchItemSchema.safeParse({
      ...input,
      id: old?.id ?? crypto.randomUUID(),
      shopId: adapter.id,
      product,
      label: input.label?.trim() || adapter.labelFromUrl(url),
      createdAt: old?.createdAt ?? Date.now(),
    });
    if (!parsed.success) throw new Error(summarizeZodError(parsed.error));
    const item = parsed.data;
    saved = item;
    return {
      ...s,
      watchList: old
        ? s.watchList.map((i) => (i.id === item.id ? item : i))
        : [...s.watchList, item],
    };
  });
  if (!saved) throw new Error('not saved');
  return saved;
}

export async function removeItem(id: string): Promise<void> {
  await settingsRepo.update((s) => ({ ...s, watchList: s.watchList.filter((i) => i.id !== id) }));
}

export async function itemById(id: string): Promise<WatchItem> {
  const item = (await settingsRepo.load()).settings.watchList.find((i) => i.id === id);
  if (!item) throw new Error('watch item not found');
  return item;
}
