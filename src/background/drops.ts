// Timed drops, background side (the decisions are in core/drop.ts).
//
// Alarms: "qs-drop-open|<item>" at drop time − lead opens the product page in a foreground
// tab; "qs-drop-at|<item>" at the drop time is a backstop in case the page's own timer didn't
// fire (discarded tab, …); "qs-drop-tick" every 30 s while a drop is open watches for stalled
// tabs (error pages run no content script, so they never report) and the end of the window.
// Between page loads the service worker may sleep: each reload wakes it with a page report.

import { decideDrop, dropEndsAt, dropOpenAt, type DropSession } from '../core/drop';
import type { Run } from '../core/fsm';
import { hasTrigger, pendingDrop, type ItemStatusKind } from '../core/items';
import { Mutex } from '../core/mutex';
import type { WatchItem } from '../core/settings/schema';
import { pickSize } from '../core/sizes';
import type { PageKind } from '../core/types';
import { getAdapter, shopSettingsOf } from '../shops/registry';
import { notify } from './notifications';
import type { StartResult } from './runtime';
import { drops, items, log, runs, settingsRepo } from './services';
import { sendToTab, tabExists } from './tabs';
import { scheduleNextPoll } from './watcher';

export const DROP_OPEN_ALARM = 'qs-drop-open|';
export const DROP_AT_ALARM = 'qs-drop-at|';
export const DROP_TICK_ALARM = 'qs-drop-tick';
export const isDropAlarm = (name: string) =>
  name === DROP_TICK_ALARM || name.startsWith(DROP_OPEN_ALARM) || name.startsWith(DROP_AT_ALARM);

/** Drop checks must answer fast: a wanted size or not, within this. */
const SIZES_TIMEOUT_MS = 4000;
/** No page report this long after a planned reload → reload from the background. */
const STALL_GRACE_MS = 20_000;

/** Stopped by you, or waiting for a passing site check: no drop tab. */
const NOT_ARMED = new Set<ItemStatusKind | undefined>(['PAUSED', 'ARMING', 'ARM_FAILED']);

const mutex = new Mutex();
const clock = (t: number) => new Date(t).toLocaleTimeString();

// ---- scheduling -----------------------------------------------------------------------------

/** Keeps the alarms in line with the settings; ends sessions whose drop was changed/removed.
 *  Called by the watcher's reconcile (start-up, settings change). */
export function syncDropAlarms(): Promise<void> {
  return mutex.run(async () => {
    const { settings } = await settingsRepo.load();
    const statuses = await items.all();
    const sessions = await drops.all();
    const now = Date.now();
    const wanted = new Map<string, number>(); // alarm name → when

    for (const item of settings.watchList) {
      const adapter = getAdapter(item.shopId);
      const shopOn = !!adapter && adapter.isEnabled(shopSettingsOf(adapter, settings));
      const st = statuses[item.id];
      const d =
        shopOn && item.enabled && !NOT_ARMED.has(st?.status)
          ? pendingDrop(item, st, now)
          : undefined;
      const session = sessions[item.id];
      if (session && (!d || d.at !== session.at)) {
        log.info(`drop for "${item.label}" was changed or switched off; stopping it`);
        await drops.remove(item.id);
        continue;
      }
      if (!d) continue;
      if (!session) wanted.set(DROP_OPEN_ALARM + item.id, Math.max(dropOpenAt(d), now + 500));
      if (d.at > now) wanted.set(DROP_AT_ALARM + item.id, d.at);
    }
    for (const id of Object.keys(sessions)) {
      if (!settings.watchList.some((i) => i.id === id)) await drops.remove(id);
    }

    for (const a of await chrome.alarms.getAll()) {
      if (!a.name.startsWith(DROP_OPEN_ALARM) && !a.name.startsWith(DROP_AT_ALARM)) continue;
      const when = wanted.get(a.name);
      if (when === undefined) await chrome.alarms.clear(a.name);
      else if (Math.abs(a.scheduledTime - when) < 1000) wanted.delete(a.name); // already set
    }
    for (const [name, when] of wanted) await chrome.alarms.create(name, { when });
    await syncTick();
  });
}

async function syncTick(): Promise<void> {
  const open = Object.keys(await drops.all()).length > 0;
  const tick = await chrome.alarms.get(DROP_TICK_ALARM);
  if (open && !tick) await chrome.alarms.create(DROP_TICK_ALARM, { periodInMinutes: 0.5 });
  if (!open && tick) await chrome.alarms.clear(DROP_TICK_ALARM);
}

export function onDropAlarm(name: string): Promise<void> {
  if (name === DROP_TICK_ALARM) return mutex.run(tick);
  if (name.startsWith(DROP_AT_ALARM))
    return mutex.run(() => atBackstop(name.slice(DROP_AT_ALARM.length)));
  return mutex.run(() => openDrop(name.slice(DROP_OPEN_ALARM.length)));
}

// ---- opening, page reports, ending ----------------------------------------------------------

async function openDrop(itemId: string): Promise<void> {
  const { settings } = await settingsRepo.load();
  const item = settings.watchList.find((i) => i.id === itemId);
  const st = await items.get(itemId);
  const d =
    item?.enabled && st?.status !== 'PAUSED' ? pendingDrop(item, st, Date.now()) : undefined;
  if (!item || !d || (await drops.get(itemId))) return;

  // Open blank first, so the session exists before the product page reports itself.
  const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
  if (tab.id === undefined) return;
  await drops.put({
    itemId,
    tabId: tab.id,
    at: d.at,
    endsAt: dropEndsAt(d),
    refreshSec: d.refreshSec,
    openedAt: Date.now(),
    reloads: 0,
  });
  await syncTick();
  await items.update(itemId, (s) => ({
    ...s,
    status: 'WATCHING',
    nextDueAt: undefined,
    message: `drop at ${clock(d.at)}: page open, waiting`,
  }));
  const busy = (await runs.active()).length > 0;
  await notify(
    'info',
    `Drop soon: ${item.label}`,
    `Opened the product page; it reloads at ${clock(d.at)} and every ~${d.refreshSec} s after.` +
      (busy ? ' Another run is in progress: finish or stop it, or it will block buying.' : ''),
    { tabId: tab.id },
  );
  log.info(`drop "${item.label}": tab opened, drop at ${clock(d.at)}`);
  await chrome.tabs.update(tab.id, { url: item.url });
}

type StartInTab = (item: WatchItem, tabId: number) => Promise<StartResult>;

/** A page in a drop tab reported itself (called with the tab lock held). */
export async function handleDropPage(s: DropSession, kind: PageKind, start: StartInTab) {
  const now = Date.now();
  const { settings } = await settingsRepo.load();
  const item = settings.watchList.find((i) => i.id === s.itemId);
  if (!item?.enabled) return endDrop(s, 'the watch item was removed or switched off');
  if (s.buying) return; // the run owns the tab (its reports go to the run)

  let available = false;
  let note: string;
  if (kind === 'product') {
    try {
      const r = await sendToTab(s.tabId, 'content.sizes', { timeoutMs: SIZES_TIMEOUT_MS });
      const pick = pickSize(item.sizes, r.sizes);
      available = pick !== null;
      const inStock = r.sizes.filter((x) => x.available).map((x) => x.label);
      note = pick
        ? `size ${pick.label} available`
        : `not available yet (in stock: ${inStock.join(', ') || 'none'})`;
    } catch (e) {
      note = `sizes not readable yet (${e instanceof Error ? e.message : String(e)})`;
    }
  } else {
    note = `not a product page yet (${kind})`;
  }

  let decision = decideDrop(s, now, available, settings.general.jitterPct);
  if (decision.action === 'buy') {
    log.info(`drop "${item.label}": ${note} → buying`);
    await drops.update(s.itemId, (d) => ({ ...d, buying: true, lastReportAt: now }));
    const res = await start(item, s.tabId);
    if (res.ok) {
      await notify('restock', `Drop is live: ${item.label}`, `${note}. Checkout started.`, {
        tabId: s.tabId,
      });
      return;
    }
    // Another run blocks buying: keep refreshing and tell you once.
    await drops.update(s.itemId, (d) => ({ ...d, buying: false }));
    if (!s.blockedNotified) {
      await notify(
        'failure',
        `Drop: can't buy ${item.label} yet`,
        `${note}, but ${res.error}. Finish or stop that run; the drop tab keeps refreshing.`,
        { tabId: s.tabId },
      );
      await drops.update(s.itemId, (d) => ({ ...d, blockedNotified: true }));
    }
    decision = decideDrop(s, now, false, settings.general.jitterPct);
  }

  if (decision.action === 'end') return endDrop(s, decision.reason);
  if (decision.action !== 'reload') return;
  const at = decision.at;
  const updated = await drops.update(s.itemId, (d) => ({
    ...d,
    lastReportAt: now,
    nextReloadAt: at,
    reloads: d.reloads + (now >= d.at ? 1 : 0),
  }));
  try {
    await sendToTab(s.tabId, 'content.reloadAt', { at });
  } catch {
    log.debug('drop tab did not take the reload request; the backstop tick will reload it');
  }
  await items.update(s.itemId, (st) => ({
    ...st,
    status: 'WATCHING',
    message:
      now < s.at
        ? `drop at ${clock(s.at)}: page open, waiting`
        : `drop live: ${note} · reload #${updated?.reloads ?? 0}`,
  }));
  log.debug(`drop "${item.label}": ${note}; next reload at ${clock(at)}`);
}

/** Called when a run started by a drop reached its end (or parked at the pay step). */
export async function dropRunEnded(run: Run): Promise<void> {
  const s = await drops.get(run.itemId);
  if (!s?.buying) return;
  const soldOutAgain =
    run.state === 'FAILED' &&
    (run.failure?.code === 'NO_SIZE_AVAILABLE' || run.failure?.code === 'STUCK') &&
    Date.now() < s.endsAt;
  if (!soldOutAgain) {
    await drops.remove(s.itemId);
    await items.update(s.itemId, (st) => ({ ...st, dropDoneAt: s.at }));
    await syncTick();
    return;
  }
  // Sizes come back during drops (carts expire): keep refreshing until the window ends.
  log.info(`drop run ended with ${run.failure?.code}; refreshing again`);
  const { settings } = await settingsRepo.load();
  const d = decideDrop(s, Date.now(), false, settings.general.jitterPct);
  if (d.action !== 'reload') return endDrop({ ...s, buying: false }, 'the drop window ended');
  await drops.update(s.itemId, (x) => ({ ...x, buying: false, nextReloadAt: d.at }));
  await items.update(s.itemId, (st) => ({
    ...st,
    status: 'WATCHING',
    message: 'drop live: sold out again, refreshing',
  }));
  try {
    await sendToTab(s.tabId, 'content.reloadAt', { at: d.at });
  } catch {
    /* the tick reloads it */
  }
}

/** Ends a drop without a purchase. The tab stays open. The drop is marked handled. */
async function endDrop(s: DropSession, reason: string): Promise<void> {
  await drops.remove(s.itemId);
  const { settings } = await settingsRepo.load();
  const item = settings.watchList.find((i) => i.id === s.itemId);
  const restock = !!item && hasTrigger(item, 'restock');
  await items.update(s.itemId, (st) => ({
    ...st,
    dropDoneAt: s.at,
    status: restock ? 'WATCHING' : 'DONE',
    nextDueAt: restock ? Date.now() + 5000 : undefined,
    message: `drop ended: ${reason}`,
  }));
  log.info(`drop "${item?.label ?? s.itemId}" ended: ${reason}`);
  if (item) await notify('info', `Drop ended: ${item.label}`, reason, { tabId: s.tabId });
  await syncTick();
  await scheduleNextPoll();
}

/** "Stop" in the UI while a drop is open. */
export function stopDrop(itemId: string): Promise<void> {
  return mutex.run(async () => {
    await drops.remove(itemId);
    await syncTick();
  });
}

// ---- backstops ------------------------------------------------------------------------------

async function tick(): Promise<void> {
  const now = Date.now();
  for (const s of Object.values(await drops.all())) {
    if (!(await tabExists(s.tabId))) {
      await endDrop(s, 'the drop tab was closed');
    } else if (s.buying) {
      const running = (await runs.active()).some((r) => r.itemId === s.itemId);
      if (!running) await drops.update(s.itemId, (d) => ({ ...d, buying: false }));
    } else if (now >= s.endsAt) {
      await endDrop(s, 'the drop window ended');
    } else {
      const planned = s.nextReloadAt ?? s.openedAt;
      const reported = s.lastReportAt ?? 0;
      if (now > planned + STALL_GRACE_MS && reported < planned) {
        log.info('drop tab did not report after its reload; reloading it');
        await drops.update(s.itemId, (d) => ({ ...d, nextReloadAt: now }));
        await chrome.tabs.reload(s.tabId).catch(() => undefined);
      }
    }
  }
  await syncTick();
}

/** At the drop time: reload unless the page already did (its own timer is more precise). */
async function atBackstop(itemId: string): Promise<void> {
  const s = await drops.get(itemId);
  if (!s || s.buying || (s.lastReportAt ?? 0) >= s.at) return;
  setTimeout(() => {
    void (async () => {
      const cur = await drops.get(itemId);
      if (cur && !cur.buying && (cur.lastReportAt ?? 0) < cur.at) {
        log.info('drop time passed without a reload from the page; reloading the drop tab');
        await chrome.tabs.reload(cur.tabId).catch(() => undefined);
      }
    })();
  }, 3000);
}
