/**
 * Async mutex. JS is single-threaded, but `await` points interleave tasks, so a
 * read-modify-write on storage (`get` → change → `set`) can race with another event handler.
 * Like a QMutex, except waiting doesn't block a thread: it just queues the continuation.
 */
export class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
