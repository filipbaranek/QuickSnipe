// Service worker entry point (the extension's "background process").
// Chrome starts it on demand for events and kills it when idle, so every listener must be
// registered synchronously at top level on each start (like connecting signals before exec()).

import { isDropAlarm, onDropAlarm } from './drops';
import type { VaultReply } from '../core/messages';
import type { Result } from '../core/result';
import { GeneralSettingsSchema } from '../core/settings/schema';
import { KEYS } from '../storage/keys';
import type { VaultError, VaultStatus } from '../storage/vault-service';
import { debugApi } from './debug';
import { HEALTH_ALARM, onFingerprint, recoverInterruptedCheck, runCheck } from './health';
import { notify, onNotificationClicked } from './notifications';
import { installRouter } from './router';
import { itemById, removeItem, saveItem, setField } from './commands';
import { abortRun, cvvForRun, handlePageReady, onTabRemoved, startRun, watchdog } from './runtime';
import { init, log, logBuffer, runs, setLogLevel, settingsRepo, vault } from './services';
import { arm, pause, pollDue, POLL_ALARM, reconcile, WATCHDOG_ALARM } from './watcher';

// Content scripts must never read session storage (it holds the decrypted vault).
// TRUSTED_CONTEXTS is Chrome's default; set explicitly so it can't silently change.
void chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

const vaultReply = (r: Result<VaultStatus, VaultError>): VaultReply =>
  r.ok ? { ok: true, status: r.value } : { ok: false, error: r.error };

const logError = (what: string) => (e: unknown) => log.error(`${what} failed`, e);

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

    'settings.set': async (m) => {
      await setField(m.scope, m.path, m.value);
      return {};
    },
    'items.save': async (m) => ({ id: (await saveItem(m.item)).id }),
    'items.remove': async (m) => {
      const run = await runs.byItem(m.id);
      if (run) await abortRun(run.id, 'watch item was deleted');
      await removeItem(m.id);
      return {};
    },
    'items.action': async (m) => {
      const item = await itemById(m.id);
      if (m.action === 'start') await arm(item.id);
      else if (m.action === 'stop') {
        const run = await runs.byItem(item.id);
        if (run) await abortRun(run.id);
        await pause(item.id);
      } else {
        const r = await startRun(item, { trigger: 'manual' });
        if (!r.ok) throw new Error(r.error);
      }
      return {};
    },
    'runs.abort': async (m) => {
      await abortRun(m.runId);
      return {};
    },
    'health.run': (m) => {
      void runCheck(m.shopId, m.level, 'manual').catch(async (e: unknown) => {
        logError('site check')(e);
        await notify('failure', 'Site check not run', e instanceof Error ? e.message : String(e));
      });
      return { started: true };
    },

    // From content scripts. Acknowledge immediately; the flow continues asynchronously.
    'page.ready': (m, sender) => {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        void handlePageReady(tabId, m.url, m.kind).catch(logError('page handling'));
      }
      return { ack: true };
    },
    'page.fingerprint': (m, sender) => {
      if (sender.tab?.id !== undefined) {
        void onFingerprint(sender.tab.id, m.shopId, m.fingerprint).catch(logError('fingerprint'));
      }
      return { ack: true };
    },
    'vault.cvv': async (m, sender) => ({ cvv: await cvvForRun(m.runId, sender.tab?.id) }),
  },
  log,
);

chrome.runtime.onInstalled.addListener((details) => {
  log.info(`installed/updated (${details.reason}), v${chrome.runtime.getManifest().version}`);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM) void pollDue().catch(logError('stock polling'));
  else if (alarm.name === WATCHDOG_ALARM) void watchdog().catch(logError('watchdog'));
  else if (alarm.name === HEALTH_ALARM) void reconcile().catch(logError('site check schedule'));
  else if (isDropAlarm(alarm.name)) void onDropAlarm(alarm.name).catch(logError('timed drop'));
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void onTabRemoved(tabId).catch(logError('tab cleanup'));
});

chrome.notifications.onClicked.addListener(onNotificationClicked);

// Settings changed (options page, popup, qs.*): follow the log level, re-sync item statuses.
let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[KEYS.settings];
  if (area !== 'local' || !change) return;
  const general = GeneralSettingsSchema.safeParse(
    (change.newValue as { general?: unknown } | undefined)?.general,
  );
  if (general.success) setLogLevel(general.data.logLevel);
  clearTimeout(reconcileTimer);
  reconcileTimer = setTimeout(() => void reconcile().catch(logError('reconcile')), 300);
});

(globalThis as unknown as { qs: typeof debugApi }).qs = debugApi;

init()
  .then(async () => {
    await settingsRepo.load(); // writes defaults on first install, migrates on update
    await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
    await recoverInterruptedCheck();
    await reconcile();
    log.info('service worker started (type qs.help() in this console)');
  })
  .catch(logError('start-up'));
