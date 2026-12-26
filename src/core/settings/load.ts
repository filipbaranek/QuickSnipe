import { z } from 'zod';
import {
  GeneralSettingsSchema,
  SETTINGS_VERSION,
  WatchItemSchema,
  type Settings,
  type WatchItem,
} from './schema';

/** Migrates raw settings from version `n` to `n + 1`. Register as MIGRATIONS[n]. */
export type Migration = (raw: Record<string, unknown>) => Record<string, unknown>;

/** Example for the future: `1: (s) => ({ ...s, version: 2, general: { ...renamed } })` */
export const MIGRATIONS: Readonly<Record<number, Migration>> = {};

export interface LoadResult {
  settings: Settings;
  /** Human-readable problems that were repaired (shown in the options page). */
  warnings: string[];
  /** True if the stored data differs from `settings` and should be written back. */
  changed: boolean;
}

export function defaultSettings(): Settings {
  return {
    version: SETTINGS_VERSION,
    general: GeneralSettingsSchema.parse({}),
    shops: {},
    watchList: [],
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function summarizeZodError(e: z.ZodError): string {
  return e.issues
    .slice(0, 3)
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}

/**
 * Turns whatever is in storage into valid Settings. Never throws: invalid parts are replaced
 * by defaults (general) or dropped (watch items), and each repair is reported as a warning.
 */
export function normalizeSettings(
  raw: unknown,
  migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
): LoadResult {
  const warnings: string[] = [];
  if (raw === undefined) return { settings: defaultSettings(), warnings, changed: true };
  if (!isRecord(raw)) {
    warnings.push('Stored settings were not an object; reset to defaults.');
    return { settings: defaultSettings(), warnings, changed: true };
  }

  // 1. Migrate step by step to the current version.
  let data: Record<string, unknown> = raw;
  let version = typeof raw.version === 'number' ? raw.version : 1;
  if (version > SETTINGS_VERSION) {
    warnings.push(
      `Settings were written by a newer version (v${version}); reading them as v${SETTINGS_VERSION}.`,
    );
    version = SETTINGS_VERSION;
  }
  while (version < SETTINGS_VERSION) {
    const m = migrations[version];
    if (!m) {
      warnings.push(`No migration from settings v${version}; reset to defaults.`);
      return { settings: defaultSettings(), warnings, changed: true };
    }
    data = m(data);
    version++;
  }

  // 2. Validate each part separately, so one bad field doesn't wipe everything.
  const general = GeneralSettingsSchema.safeParse(data.general ?? {});
  if (!general.success) {
    warnings.push(
      `General settings invalid (${summarizeZodError(general.error)}); using defaults.`,
    );
  }

  const shops = isRecord(data.shops) ? data.shops : {};
  if (data.shops !== undefined && !isRecord(data.shops)) warnings.push('Shop settings reset.');

  const watchList: WatchItem[] = [];
  const seen = new Set<string>();
  const rawList = Array.isArray(data.watchList) ? (data.watchList as unknown[]) : [];
  for (const [i, it] of rawList.entries()) {
    const parsed = WatchItemSchema.safeParse(it);
    if (!parsed.success) {
      warnings.push(`Watch item #${i + 1} dropped: ${summarizeZodError(parsed.error)}`);
    } else if (seen.has(parsed.data.id)) {
      warnings.push(`Watch item #${i + 1} dropped: duplicate id`);
    } else {
      seen.add(parsed.data.id);
      watchList.push(parsed.data);
    }
  }

  const settings: Settings = {
    version: SETTINGS_VERSION,
    general: general.success ? general.data : GeneralSettingsSchema.parse({}),
    shops,
    watchList,
  };
  return { settings, warnings, changed: JSON.stringify(raw) !== JSON.stringify(settings) };
}
