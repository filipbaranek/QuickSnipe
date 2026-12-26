// Service worker entry point (the extension's "background process").
// Chrome starts it on demand for events and kills it when idle, so every listener must be
// registered synchronously at top level on each start (like connecting signals before exec()).

import { GeneralSettingsSchema } from '../core/settings/schema';
import type { VaultReply } from '../core/messages';
import type { Result } from '../core/result';
import type { VaultError, VaultStatus } from '../storage/vault-service';
import { KEYS } from '../storage/keys';
import { debugApi } from './debug';
import { installRouter } from './router';
import { init, log, logBuffer, setLogLevel, settingsRepo, vault } from './services';

// Content scripts must never read session storage (it holds the decrypted vault).
// TRUSTED_CONTEXTS is Chrome's default; set explicitly so it can't silently change.
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

const vaultReply = (r: Result<VaultStatus, VaultError>): VaultReply =>
  r.ok ? { ok: true, status: r.value } : { ok: false, error: r.error };

installRouter(
  {
    ping: () => ({ at: Date.now() }),
    'vault.status': async () => ({ status: await vault.status() }),
    'vault.create': async (m) => vaultReply(await vault.create(m.password, m.secrets)),
    'vault.unlock': async (m) => vaultReply(await vault.unlock(m.password)),
    'vault.update': async (m) =>
      vaultReply(await vault.update(m.password, m.secrets, m.newPassword)),
    'vault.lock': async () => ({ status: await vault.lock() }),
    'vault.destroy': async () => ({ status: await vault.destroy() }),
    'logs.get': (m) => ({ entries: logBuffer.toArray().slice(-(m.limit ?? 200)) }),
  },
  log,
);

chrome.runtime.onInstalled.addListener((details) => {
  log.info(`installed/updated (${details.reason}), v${chrome.runtime.getManifest().version}`);
  void settingsRepo.load(); // writes defaults on first install, migrates on update
});

// Follow log-level changes made in the options page.
chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[KEYS.settings];
  if (area !== 'local' || !change) return;
  const general = GeneralSettingsSchema.safeParse(
    (change.newValue as { general?: unknown } | undefined)?.general,
  );
  if (general.success) setLogLevel(general.data.logLevel);
});

(globalThis as unknown as { qs: typeof debugApi }).qs = debugApi;

init().then(
  () => log.info('service worker started'),
  (e: unknown) => log.error('start-up failed', e),
);
