// Service-worker singletons. Created fresh every time the worker starts; all real state is
// in chrome.storage, these objects are just access layers over it.

import {
  bufferSink,
  consoleSink,
  Logger,
  RingBuffer,
  type LogEntry,
  type LogLevel,
} from '../core/log';
import { Redactor } from '../core/redact';
import { ChromeKV } from '../storage/kv';
import { KEYS } from '../storage/keys';
import { HealthRepo } from '../storage/health-repo';
import { DropRepo, ItemStatusRepo, ProbeTabRepo } from '../storage/item-repo';
import { RunRepo } from '../storage/run-repo';
import { SettingsRepo } from '../storage/settings-repo';
import { VaultService } from '../storage/vault-service';

export const local = new ChromeKV(chrome.storage.local);
export const session = new ChromeKV(chrome.storage.session);

export const redactor = new Redactor();
export const logBuffer = new RingBuffer<LogEntry>(500);

let logLevel: LogLevel = 'info';
export const setLogLevel = (l: LogLevel): void => {
  logLevel = l;
};

// Logs are mirrored to session storage (debounced) so they survive worker restarts.
let persistTimer: ReturnType<typeof setTimeout> | undefined;
const persistSink = (): void => {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => void session.set(KEYS.logs, logBuffer.toArray()), 500);
};

export const log = new Logger({
  scope: 'bg',
  sinks: [consoleSink, bufferSink(logBuffer), persistSink],
  redactor,
  level: () => logLevel,
});

export const settingsRepo = new SettingsRepo(local);
export const runs = new RunRepo(local, session);
export const items = new ItemStatusRepo(local);
export const probes = new ProbeTabRepo(session);
export const drops = new DropRepo(session);
export const health = new HealthRepo(local);
export const vault = new VaultService(local, session, {
  // The decrypted CVV is registered with the redactor so it can never appear in a log line.
  onUnlock: (s) => {
    if (s.cvv) redactor.addSecret(s.cvv);
  },
  onLock: () => redactor.clearSecrets(),
});

/** Async start-up work (listeners are registered synchronously in index.ts before this). */
export async function init(): Promise<void> {
  const previous = (await session.get<LogEntry[]>(KEYS.logs)) ?? [];
  logBuffer.replace([...previous, ...logBuffer.toArray()]);
  await vault.restore();
  const { settings, warnings } = await settingsRepo.load();
  setLogLevel(settings.general.logLevel);
  for (const w of warnings) log.warn(`settings: ${w}`);
}
