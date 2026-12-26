import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defaultSettings, normalizeSettings } from '../../src/core/settings/load';
import { readShopSettings, writeShopSettings } from '../../src/core/settings/shop';
import { SETTINGS_VERSION } from '../../src/core/settings/schema';
import { MemoryKV } from '../../src/storage/kv';
import { SettingsRepo } from '../../src/storage/settings-repo';

const item = (over: Record<string, unknown> = {}) => ({
  id: 'a',
  shopId: 'zara',
  url: 'https://www.zara.com/cz/en/shirt-p123.html?v1=456',
  product: { productId: '123', colorId: '456' },
  label: 'Shirt',
  sizes: ['M', 'L'],
  createdAt: 1,
  ...over,
});

describe('settings', () => {
  it('defaults are safe: dry run ON, auto-place OFF, 60 s polling', () => {
    const s = defaultSettings();
    expect(s.general.dryRun).toBe(true);
    expect(s.general.autoPlaceOrder).toBe(false);
    expect(s.general.pollIntervalSec).toBe(60);
    expect(s.general.notifications.sound).toBe(true);
  });

  it('undefined (first install) → defaults, flagged as changed', () => {
    const r = normalizeSettings(undefined);
    expect(r.settings).toEqual(defaultSettings());
    expect(r.changed).toBe(true);
    expect(r.warnings).toEqual([]);
  });

  it('fills missing fields and item defaults', () => {
    const r = normalizeSettings({
      version: 1,
      general: { pollIntervalSec: 90 },
      watchList: [item()],
    });
    expect(r.settings.general.pollIntervalSec).toBe(90);
    expect(r.settings.general.dryRun).toBe(true);
    expect(r.settings.watchList[0]).toMatchObject({
      quantity: 1,
      enabled: true,
      triggers: [{ kind: 'restock' }],
    });
  });

  it('rejects a poll interval below the minimum (general reset with warning)', () => {
    const r = normalizeSettings({ version: 1, general: { pollIntervalSec: 5 } });
    expect(r.settings.general.pollIntervalSec).toBe(60);
    expect(r.warnings[0]).toMatch(/pollIntervalSec/);
  });

  it('drops only the invalid watch items', () => {
    const r = normalizeSettings({
      version: 1,
      watchList: [item(), item({ id: 'b', sizes: [] }), item({ id: 'c', url: 'http://x' }), item()],
    });
    expect(r.settings.watchList.map((i) => i.id)).toEqual(['a']);
    expect(r.warnings).toHaveLength(3); // empty sizes, non-https, duplicate id
  });

  it('rejects duplicate trigger kinds', () => {
    const r = normalizeSettings({
      version: 1,
      watchList: [item({ triggers: [{ kind: 'restock' }, { kind: 'restock' }] })],
    });
    expect(r.settings.watchList).toEqual([]);
  });

  it('keeps shop sections opaque', () => {
    const r = normalizeSettings({ version: 1, shops: { zara: { baseUrl: 'x' } } });
    expect(r.settings.shops).toEqual({ zara: { baseUrl: 'x' } });
  });

  it('runs migrations in order', () => {
    const migrations = {
      0: (s: Record<string, unknown>) => ({ ...s, version: 1, general: { jitterPct: s.jitter } }),
    };
    const r = normalizeSettings({ version: 0, jitter: 10 }, migrations);
    expect(r.settings.version).toBe(SETTINGS_VERSION);
    expect(r.settings.general.jitterPct).toBe(10);
  });

  it('missing migration → defaults with a warning', () => {
    const r = normalizeSettings({ version: 0 });
    expect(r.warnings[0]).toMatch(/No migration/);
  });
});

describe('per-shop settings', () => {
  const Schema = z.object({
    baseUrl: z.url().default('https://www.zara.com/cz/en/'),
    delivery: z.object({ method: z.enum(['home', 'store']).default('home') }).prefault({}),
  });

  it('missing section → shop defaults', () => {
    expect(readShopSettings(defaultSettings(), 'zara', Schema).value).toEqual({
      baseUrl: 'https://www.zara.com/cz/en/',
      delivery: { method: 'home' },
    });
  });

  it('invalid section → defaults + warning', () => {
    const s = { ...defaultSettings(), shops: { zara: { baseUrl: 'not a url' } } };
    const r = readShopSettings(s, 'zara', Schema);
    expect(r.value.baseUrl).toBe('https://www.zara.com/cz/en/');
    expect(r.warning).toMatch(/zara settings invalid/);
  });

  it('write validates', () => {
    const s = writeShopSettings(defaultSettings(), 'zara', Schema, {
      baseUrl: 'https://www.zara.com/de/de/',
    });
    expect(s.shops.zara).toEqual({
      baseUrl: 'https://www.zara.com/de/de/',
      delivery: { method: 'home' },
    });
    expect(() => writeShopSettings(s, 'zara', Schema, { baseUrl: 5 })).toThrow();
  });
});

describe('SettingsRepo', () => {
  it('writes defaults on first load and round-trips saves', async () => {
    const kv = new MemoryKV();
    const repo = new SettingsRepo(kv);
    await repo.load();
    expect(kv.data.get('settings')).toEqual(defaultSettings());
    await repo.update((s) => ({ ...s, general: { ...s.general, dryRun: false } }));
    expect((await repo.load()).settings.general.dryRun).toBe(false);
  });

  it('refuses to save invalid settings', async () => {
    const repo = new SettingsRepo(new MemoryKV());
    const bad = defaultSettings();
    bad.general.pollIntervalSec = 1;
    await expect(repo.save(bad)).rejects.toThrow();
  });
});
