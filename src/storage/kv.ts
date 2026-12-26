// Minimal key-value storage interface, so repositories can run against chrome.storage in the
// extension and against an in-memory map in unit tests (dependency injection, like passing
// an abstract interface pointer instead of a concrete class).

export interface KVStore {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

/** chrome.storage.local (on disk, persistent) or chrome.storage.session (memory only). */
export class ChromeKV implements KVStore {
  constructor(private readonly area: chrome.storage.StorageArea) {}

  async get<T = unknown>(key: string): Promise<T | undefined> {
    const r = await this.area.get(key);
    return r[key] as T | undefined;
  }
  async set(key: string, value: unknown): Promise<void> {
    await this.area.set({ [key]: value });
  }
  async remove(key: string): Promise<void> {
    await this.area.remove(key);
  }
}

/** For tests. Values are deep-copied, like chrome.storage serializing them. */
export class MemoryKV implements KVStore {
  readonly data = new Map<string, unknown>();

  get<T = unknown>(key: string): Promise<T | undefined> {
    const v = this.data.get(key);
    return Promise.resolve(v === undefined ? undefined : (structuredClone(v) as T));
  }
  set(key: string, value: unknown): Promise<void> {
    this.data.set(key, structuredClone(value));
    return Promise.resolve();
  }
  remove(key: string): Promise<void> {
    this.data.delete(key);
    return Promise.resolve();
  }
}
