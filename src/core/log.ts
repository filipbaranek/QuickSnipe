import { Redactor } from './redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export interface LogEntry {
  t: number;
  level: LogLevel;
  scope: string;
  msg: string;
  data?: unknown;
}

export type LogSink = (e: LogEntry) => void;

/** Fixed-size buffer keeping the newest N items (like a circular QQueue). */
export class RingBuffer<T> {
  private items: T[] = [];
  constructor(readonly capacity: number) {}
  push(x: T): void {
    this.items.push(x);
    if (this.items.length > this.capacity) this.items.splice(0, this.items.length - this.capacity);
  }
  toArray(): T[] {
    return [...this.items];
  }
  replace(xs: readonly T[]): void {
    this.items = xs.slice(-this.capacity);
  }
  clear(): void {
    this.items = [];
  }
}

export interface LoggerOptions {
  scope: string;
  sinks: LogSink[];
  redactor: Redactor;
  level: () => LogLevel;
  now?: () => number;
}

/** Every entry passes through the Redactor before reaching any sink. */
export class Logger {
  constructor(private readonly o: LoggerOptions) {}

  child(scope: string): Logger {
    return new Logger({ ...this.o, scope: `${this.o.scope}:${scope}` });
  }

  debug(msg: string, data?: unknown): void {
    this.write('debug', msg, data);
  }
  info(msg: string, data?: unknown): void {
    this.write('info', msg, data);
  }
  warn(msg: string, data?: unknown): void {
    this.write('warn', msg, data);
  }
  error(msg: string, data?: unknown): void {
    this.write('error', msg, data);
  }

  private write(level: LogLevel, msg: string, data: unknown): void {
    if (RANK[level] < RANK[this.o.level()]) return;
    const entry: LogEntry = {
      t: (this.o.now ?? Date.now)(),
      level,
      scope: this.o.scope,
      msg: this.o.redactor.text(msg),
    };
    if (data !== undefined) entry.data = this.o.redactor.value(data);
    for (const sink of this.o.sinks) {
      try {
        sink(entry);
      } catch {
        // a broken sink must never break the caller
      }
    }
  }
}

export const consoleSink: LogSink = (e) => {
  const line = `[QuickSnipe ${e.scope}] ${e.msg}`;
  const args = e.data === undefined ? [line] : [line, e.data];
  if (e.level === 'error') console.error(...args);
  else if (e.level === 'warn') console.warn(...args);
  else if (e.level === 'info') console.info(...args);
  else console.debug(...args);
};

export const bufferSink =
  (buf: RingBuffer<LogEntry>): LogSink =>
  (e) =>
    buf.push(e);
