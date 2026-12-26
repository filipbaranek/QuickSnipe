import { Mutex } from '../core/mutex';
import {
  normalizeSettings,
  MIGRATIONS,
  type LoadResult,
  type Migration,
} from '../core/settings/load';
import { SettingsSchema, type Settings } from '../core/settings/schema';
import type { KVStore } from './kv';
import { KEYS } from './keys';

export class SettingsRepo {
  private readonly mutex = new Mutex();

  constructor(
    private readonly local: KVStore,
    private readonly migrations: Readonly<Record<number, Migration>> = MIGRATIONS,
  ) {}

  /** Loads, repairs and (if anything was repaired/migrated) writes back. */
  load(): Promise<LoadResult> {
    return this.mutex.run(async () => {
      const result = normalizeSettings(await this.local.get(KEYS.settings), this.migrations);
      if (result.changed) await this.local.set(KEYS.settings, result.settings);
      return result;
    });
  }

  /** Validates and saves. Throws (ZodError) if invalid, so bad UI input never gets stored. */
  async save(settings: Settings): Promise<void> {
    const valid = SettingsSchema.parse(settings); // async fn: a throw becomes a rejected promise
    await this.mutex.run(() => this.local.set(KEYS.settings, valid));
  }

  /** Atomic read-modify-write. */
  update(fn: (s: Settings) => Settings): Promise<Settings> {
    return this.mutex.run(async () => {
      const { settings } = normalizeSettings(await this.local.get(KEYS.settings), this.migrations);
      const next = SettingsSchema.parse(fn(settings));
      await this.local.set(KEYS.settings, next);
      return next;
    });
  }
}
