// Restock watcher: polls watched items with the restock trigger, gently (interval ≥ 30 s,
// random jitter, exponential back-off on errors), and starts a run when a wanted size appears.
// Uses the shop's JSON endpoint if enabled and valid, otherwise loads the product page in an
// inactive tab and reads the sizes there.

import { nextItemStatus } from '../core/item-status';
import { hasTrigger, type ItemStatus } from '../core/items';
import { Mutex } from '../core/mutex';
import { earliestDue, nextDueAt } from '../core/scheduler';
import { pickSize } from '../core/sizes';
import type { WatchItem } from '../core/settings/schema';
import type { SizeOption } from '../core/types';
import { getAdapter, shopSettingsOf } from '../shops/registry';
import { emptyStatus } from '../storage/item-repo';
import { stopDrop, syncDropAlarms } from './drops';
import { autoCheck, gateFor, syncHealthAlarm, type ShopGate } from './health';
import { notify } from './notifications';
import {
  blockingRun,
  contextFor,
  intervalSecFor,
  startRun,
  type RunContext,
  type StartResult,
} from './runtime';
import { drops, items, log, probes, runs, settingsRepo } from './services';
import { closeTab, focusTab, sendToTab, waitForContent } from './tabs';

export const POLL_ALARM = 'qs-poll';
export const WATCHDOG_ALARM = 'qs-watchdog';
const PROBE_LOAD_TIMEOUT_MS = 30_000;
const NOTIFY_AFTER_FAILURES = 3;

const pollMutex = new Mutex();

/** Brings item statuses in line with the settings and the site checks (called on start-up,
 *  settings change, after a check, and by the health alarm). */
export async function reconcile(): Promise<void> {
  const { settings } = await settingsRepo.load();
  const active = await runs.active();
  const sessions = await drops.all();
  const statuses = await items.all();
  const gates = new Map<string, ShopGate>();
  for (const item of settings.watchList) {
    const adapter = getAdapter(item.shopId);
    if (!adapter?.isEnabled(shopSettingsOf(adapter, settings))) continue;
    if (!item.enabled || !item.triggers.length || gates.has(adapter.id)) continue;
    if (statuses[item.id]?.status === 'PAUSED') continue;
    gates.set(adapter.id, await gateFor(adapter, settings));
  }
  const now = Date.now();
  await items.replaceAll((cur) => {
    const next: Record<string, ItemStatus> = {};
    for (const item of settings.watchList) {
      const adapter = getAdapter(item.shopId);
      next[item.id] = nextItemStatus({
        item,
        status: cur[item.id] ?? emptyStatus(now),
        now,
        shopOn: !!adapter && adapter.isEnabled(shopSettingsOf(adapter, settings)),
        running: active.some((r) => r.itemId === item.id),
        dropOpen: sessions[item.id] !== undefined,
        gate: gates.get(item.shopId)?.gate ?? 'ok',
      });
    }
    return next;
  });
  await syncDropAlarms();
  await scheduleNextPoll();
  await syncHealthAlarm(gates.size > 0);
  for (const [shopId, g] of gates) if (g.checkDue) await autoCheck(shopId);
}

export async function scheduleNextPoll(): Promise<void> {
  const all = Object.values(await items.all());
  const due = earliestDue(
    all
      .filter((s) => s.status === 'WATCHING')
      .flatMap((s) => (s.nextDueAt === undefined ? [] : [s.nextDueAt])),
  );
  if (due === undefined) {
    await chrome.alarms.clear(POLL_ALARM);
    return;
  }
  await chrome.alarms.create(POLL_ALARM, { when: Math.max(due, Date.now() + 1000) });
}

/** "Start" in the UI: watch again from now (a handled drop whose window still runs re-opens). */
export async function arm(itemId: string): Promise<void> {
  const { settings } = await settingsRepo.load();
  const item = settings.watchList.find((i) => i.id === itemId);
  const adapter = item && getAdapter(item.shopId);
  // After a failed site check, "start" means "check again".
  if (adapter && (await gateFor(adapter, settings)).gate === 'failed') await autoCheck(adapter.id);
  await items.update(itemId, (s) => ({
    ...s,
    status: 'DISABLED', // "recompute": reconcile derives the right status from the triggers
    failures: 0,
    message: undefined,
    dropDoneAt: undefined,
    nextDueAt: undefined,
  }));
  await reconcile();
}

/** "Stop" in the UI (also stops an open drop: the tab stays, it just isn't refreshed). */
export async function pause(itemId: string): Promise<void> {
  await stopDrop(itemId);
  await items.update(itemId, (s) => ({
    ...s,
    status: 'PAUSED',
    nextDueAt: undefined,
    message: 'stopped by you',
  }));
  await syncDropAlarms();
  await scheduleNextPoll();
}

export function pollDue(): Promise<void> {
  return pollMutex.run(async () => {
    const { settings } = await settingsRepo.load();
    const statuses = await items.all();
    const now = Date.now();
    const due = settings.watchList
      .filter((i) => {
        const s = statuses[i.id];
        return (
          s?.status === 'WATCHING' &&
          s.nextDueAt !== undefined &&
          s.nextDueAt <= now + 1000 &&
          hasTrigger(i, 'restock')
        );
      })
      .sort((a, b) => (statuses[a.id]?.nextDueAt ?? 0) - (statuses[b.id]?.nextDueAt ?? 0));
    for (const item of due) {
      const c = await contextFor(item.id, item.shopId);
      if (c) await checkItem(item, c);
    }
    await scheduleNextPoll();
  });
}

export async function checkNow(itemId: string): Promise<void> {
  await items.update(itemId, (s) => ({ ...s, status: 'WATCHING', nextDueAt: Date.now() }));
  await pollDue();
}

async function checkItem(item: WatchItem, c: RunContext): Promise<void> {
  const interval = intervalSecFor(c);
  const { jitterPct, dryRun } = c.settings.general;
  if (await blockingRun()) {
    await items.update(item.id, (s) => ({
      ...s,
      nextDueAt: Date.now() + interval * 1000,
      message: 'postponed: another run is in progress',
    }));
    return;
  }

  let probeTab: number | undefined;
  try {
    let sizes: SizeOption[] | undefined;
    let source: 'api' | 'dom' = 'dom';
    if (c.adapter.stockApi && c.adapter.useStockApi(c.shop)) {
      const r = await c.adapter.stockApi.fetchStock({ url: item.url, ref: item.product }, c.shop);
      if (r.ok) {
        sizes = r.value;
        source = 'api';
      } else {
        log.warn(`stock API failed for "${item.label}"; reading the page instead`, r.error);
      }
    }
    if (!sizes) {
      const p = await probeSizes(item.url);
      sizes = p.sizes;
      probeTab = p.tabId;
    }

    const pick = pickSize(item.sizes, sizes);
    const available = sizes.filter((s) => s.available).map((s) => s.label);
    log.info(
      `stock check "${item.label}" (${source}): ${pick ? `IN STOCK, size ${pick.label}` : 'not available'}`,
      { available },
    );
    const found = sizes;
    await items.update(item.id, (s) => ({
      ...s,
      failures: 0,
      lastCheckAt: Date.now(),
      lastSizes: found,
      lastSource: source,
      message: pick
        ? `size ${pick.label} available`
        : `not available (in stock: ${available.join(', ') || 'none'})`,
      nextDueAt: pick ? undefined : nextDueAt(Date.now(), interval, jitterPct, 0),
    }));
    if (!pick) return;

    await notify(
      'restock',
      `Back in stock: ${item.label}`,
      `Size ${pick.label} is available. Starting checkout${dryRun ? ' (dry run)' : ''}.`,
      { tabId: probeTab },
    );
    let res: StartResult;
    if (probeTab !== undefined) {
      const tabId = probeTab;
      probeTab = undefined; // the run owns the tab now; don't close it below
      await focusTab(tabId);
      res = await startRun(item, { trigger: 'restock', tabId, kind: 'product' });
      await probes.remove(tabId);
      if (!res.ok) await closeTab(tabId);
    } else {
      res = await startRun(item, { trigger: 'restock' });
    }
    if (!res.ok) {
      const error = res.error;
      log.warn(`restock run not started: ${error}`);
      await items.update(item.id, (s) => ({
        ...s,
        status: 'WATCHING',
        nextDueAt: Date.now() + interval * 1000,
        message: error,
      }));
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const st = await items.update(item.id, (s) => ({
      ...s,
      failures: s.failures + 1,
      lastCheckAt: Date.now(),
      message: `check failed: ${msg}`,
      nextDueAt: nextDueAt(Date.now(), interval, jitterPct, s.failures + 1),
    }));
    log.warn(`stock check "${item.label}" failed (${st.failures}× in a row): ${msg}`);
    if (st.failures === NOTIFY_AFTER_FAILURES) {
      await notify('failure', `Stock check failing: ${item.label}`, msg);
    }
  } finally {
    if (probeTab !== undefined) {
      await probes.remove(probeTab);
      await closeTab(probeTab);
    }
  }
}

/** Loads the product page in an inactive tab and reads its sizes. Returns the open tab. */
async function probeSizes(url: string): Promise<{ sizes: SizeOption[]; tabId: number }> {
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  if (tab.id === undefined) throw new Error('could not open a tab');
  const tabId = tab.id;
  await probes.add(tabId); // registered before the product page can report itself
  try {
    await chrome.tabs.update(tabId, { url });
    const kind = await waitForContent(tabId, PROBE_LOAD_TIMEOUT_MS);
    if (kind !== 'product') throw new Error(`expected a product page, got "${kind}"`);
    const r = await sendToTab(tabId, 'content.sizes', {});
    return { sizes: r.sizes, tabId };
  } catch (e) {
    await probes.remove(tabId);
    await closeTab(tabId);
    throw e;
  }
}
