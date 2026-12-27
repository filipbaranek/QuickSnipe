import type { HealthLevel, ShopHealth } from '../core/health';
import { Mutex } from '../core/mutex';
import { KEYS } from './keys';
import type { KVStore } from './kv';

/** A check in progress. Kept in local storage so an interrupted full check (browser closed)
 *  is noticed on the next start: its item may still be in the cart. */
export interface ActiveCheck {
  shopId: string;
  level: HealthLevel;
  startedAt: number;
  stage: string;
}

export class HealthRepo {
  private readonly mutex = new Mutex();
  constructor(private readonly local: KVStore) {}

  async all(): Promise<Record<string, ShopHealth>> {
    return (await this.local.get<Record<string, ShopHealth>>(KEYS.health)) ?? {};
  }
  async get(shopId: string): Promise<ShopHealth | undefined> {
    return (await this.all())[shopId];
  }
  update(shopId: string, fn: (h: ShopHealth) => ShopHealth): Promise<ShopHealth> {
    return this.mutex.run(async () => {
      const all = await this.all();
      const next = fn(all[shopId] ?? {});
      await this.local.set(KEYS.health, { ...all, [shopId]: next });
      return next;
    });
  }
  async active(): Promise<ActiveCheck | undefined> {
    return (await this.local.get<ActiveCheck | null>(KEYS.healthActive)) ?? undefined;
  }
  async setActive(a: ActiveCheck | null): Promise<void> {
    await this.local.set(KEYS.healthActive, a);
  }
}
