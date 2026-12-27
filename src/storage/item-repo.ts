import type { ItemStatus } from '../core/items';
import { Mutex } from '../core/mutex';
import type { KVStore } from './kv';
import { KEYS } from './keys';

export const emptyStatus = (now: number): ItemStatus => ({
  status: 'DISABLED',
  updatedAt: now,
  failures: 0,
});

/** Watch-item statuses (local storage: watching resumes after a browser restart). */
export class ItemStatusRepo {
  private readonly mutex = new Mutex();
  constructor(private readonly local: KVStore) {}

  async all(): Promise<Record<string, ItemStatus>> {
    return (await this.local.get<Record<string, ItemStatus>>(KEYS.itemStatus)) ?? {};
  }
  async get(id: string): Promise<ItemStatus | undefined> {
    return (await this.all())[id];
  }

  update(id: string, fn: (cur: ItemStatus) => ItemStatus, now = Date.now()): Promise<ItemStatus> {
    return this.mutex.run(async () => {
      const map = await this.all();
      const next = { ...fn(map[id] ?? emptyStatus(now)), updatedAt: now };
      map[id] = next;
      await this.local.set(KEYS.itemStatus, map);
      return next;
    });
  }

  /** Replaces the whole map (used by reconcile, which also drops deleted items). */
  replaceAll(fn: (cur: Record<string, ItemStatus>) => Record<string, ItemStatus>) {
    return this.mutex.run(async () => {
      const next = fn(await this.all());
      await this.local.set(KEYS.itemStatus, next);
      return next;
    });
  }
}

/** Tabs opened for background stock checks (session: they're closed on browser exit anyway). */
export class ProbeTabRepo {
  private readonly mutex = new Mutex();
  constructor(private readonly session: KVStore) {}

  async list(): Promise<Record<string, number>> {
    return (await this.session.get<Record<string, number>>(KEYS.probeTabs)) ?? {};
  }
  async has(tabId: number): Promise<boolean> {
    return String(tabId) in (await this.list());
  }
  add(tabId: number, now = Date.now()): Promise<void> {
    return this.mutex.run(async () => {
      await this.session.set(KEYS.probeTabs, { ...(await this.list()), [tabId]: now });
    });
  }
  remove(tabId: number): Promise<void> {
    return this.mutex.run(async () => {
      const m = await this.list();
      delete m[String(tabId)];
      await this.session.set(KEYS.probeTabs, m);
    });
  }
}
