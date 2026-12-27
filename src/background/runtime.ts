// Run runtime: connects the shop-agnostic orchestrator to real browser tabs.
// - page reports from content scripts drive runs forward (resumable: state is in storage)
// - one run at a time (shops share one cart per account, so parallel checkouts would mix)
// - watchdog for time budgets, tab-closed handling, and item status updates after a run

import { betterResult, type CheckResult } from '../core/health';
import { STOP_TEXTS } from '../core/stop-reasons';
import { dropRunEnded, handleDropPage } from './drops';
import type { AnyShopAdapter } from '../core/adapter';
import { NavigatedAwayError } from '../core/errors';
import type { FlowContext } from '../core/flow';
import {
  createRun,
  transition,
  type Run,
  type RunEvent,
  type RunPurpose,
  type RunTrigger,
} from '../core/fsm';
import { hasTrigger, matchesItem, statusAfterRun } from '../core/items';
import { Mutex } from '../core/mutex';
import { onPageReady, type OrchestratorIO } from '../core/orchestrator';
import { effectiveIntervalSec } from '../core/scheduler';
import type { Settings, WatchItem } from '../core/settings/schema';
import type { StepCommand, StepResult } from '../core/steps';
import type { PageKind } from '../core/types';
import { findAdapter, getAdapter, shopSettingsOf } from '../shops/registry';
import { notify } from './notifications';
import { drops, items, log, probes, runs, settingsRepo, vault } from './services';
import { closeTab, ContentError, sameUrl, sendToTab, tabExists } from './tabs';
import { scheduleNextPoll } from './watcher';

/** A run parked at the pay button is closed (not failed) after this long without activity. */
const PARK_TTL_MS = 20 * 60_000;
/** After clicking pay, how long to wait for the confirmation page (3-D Secure) before warning. */
const SUBMIT_TTL_MS = 10 * 60_000;
const PROBE_TAB_TTL_MS = 2 * 60_000;

export const short = (id: string) => id.slice(0, 8);

class RunGoneError extends Error {}

// One queue per tab: page reports, steps and aborts for the same tab never interleave.
const tabLocks = new Map<number, Mutex>();
function tabLock(tabId: number | undefined): Mutex {
  const key = tabId ?? -1;
  let m = tabLocks.get(key);
  if (!m) tabLocks.set(key, (m = new Mutex()));
  return m;
}

export interface RunContext {
  item: WatchItem;
  adapter: AnyShopAdapter;
  shop: unknown;
  settings: Settings;
  flow: Omit<FlowContext, 'page'>;
}

const HEALTH_ITEM = 'health:';

/** The full site check buys (up to the pay button) this stand-in for a watch item. */
export function healthItem(adapter: AnyShopAdapter, shop: unknown): WatchItem | undefined {
  const ref = adapter.referenceProduct(shop);
  const product = ref && adapter.parseProductRef(new URL(ref.url));
  if (!ref?.size || !product) return undefined;
  return {
    id: HEALTH_ITEM + adapter.id,
    shopId: adapter.id,
    url: ref.url,
    product,
    label: 'Site check',
    sizes: [ref.size],
    quantity: 1,
    enabled: true,
    triggers: [],
    createdAt: 0,
  };
}

export async function contextFor(itemId: string, shopId: string): Promise<RunContext | null> {
  const { settings } = await settingsRepo.load();
  const adapter = getAdapter(shopId);
  if (!adapter) return null;
  const shop = shopSettingsOf(adapter, settings);
  const item = itemId.startsWith(HEALTH_ITEM)
    ? healthItem(adapter, shop)
    : settings.watchList.find((i) => i.id === itemId);
  if (!item) return null;
  return {
    item,
    adapter,
    shop,
    settings,
    flow: {
      productUrl: item.url,
      product: item.product,
      cartUrl: adapter.cartUrl(shop),
      sizes: item.sizes,
      quantity: item.quantity,
      checkout: adapter.checkoutPrefs(shop),
    },
  };
}

export function intervalSecFor(c: RunContext): number {
  return effectiveIntervalSec(
    c.settings.general.pollIntervalSec,
    c.adapter.pollIntervalOverrideSec(c.shop),
  );
}

/** Any active run blocks starting another one. */
export async function blockingRun(): Promise<Run | undefined> {
  return (await runs.active())[0];
}

// ---- page reports ----------------------------------------------------------------------------

export function handlePageReady(tabId: number, url: string, kind: PageKind): Promise<void> {
  return tabLock(tabId).run(async () => {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab) return;
    if (tab.url && !sameUrl(tab.url, url)) {
      log.debug(`ignoring stale page report for tab ${tabId}`);
      return;
    }
    const run = await runs.byTab(tabId);
    if (run) return advance(run, kind);
    if (await probes.has(tabId)) return; // background stock-check tab
    const drop = await drops.byTab(tabId);
    if (drop) {
      return handleDropPage(drop, kind, (item, tab) =>
        startRunLocked(item, { trigger: 'timedDrop', tabId: tab, kind: 'product' }),
      );
    }
    await maybeStartOnPageOpen(tabId, url, kind);
  });
}

async function maybeStartOnPageOpen(tabId: number, url: string, kind: PageKind): Promise<void> {
  if (kind !== 'product') return;
  const adapter = findAdapter(url);
  if (!adapter) return;
  const { settings } = await settingsRepo.load();
  if (!adapter.isEnabled(shopSettingsOf(adapter, settings))) return;
  const ref = adapter.parseProductRef(new URL(url));
  const item = settings.watchList.find(
    (i) =>
      i.enabled && i.shopId === adapter.id && hasTrigger(i, 'onPageOpen') && matchesItem(ref, i),
  );
  if (!item) return;
  const status = (await items.get(item.id))?.status;
  if (status === 'PAUSED' || status === 'ARMING' || status === 'ARM_FAILED') {
    log.info(`"${item.label}" opened, but it is not armed (${status})`);
    return;
  }
  log.info(`"on page open" trigger for "${item.label}"`);
  const res = await startRunLocked(item, { trigger: 'onPageOpen', tabId, kind });
  if (!res.ok) log.warn(`not started: ${res.error}`);
}

// ---- starting and advancing runs ------------------------------------------------------------

export type StartResult = { ok: true; run: Run } | { ok: false; error: string };
interface StartOptions {
  trigger: RunTrigger;
  /** Run in this tab (already showing the product page: pass `kind`). Default: new tab. */
  tabId?: number | undefined;
  kind?: PageKind | undefined;
  purpose?: RunPurpose | undefined;
}

export function startRun(item: WatchItem, opts: StartOptions): Promise<StartResult> {
  return opts.tabId === undefined
    ? startRunLocked(item, opts)
    : tabLock(opts.tabId).run(() => startRunLocked(item, opts));
}

async function startRunLocked(item: WatchItem, opts: StartOptions): Promise<StartResult> {
  const blocking = await blockingRun();
  if (blocking) return { ok: false, error: `another run is in progress (${blocking.state})` };
  const c = await contextFor(item.id, item.shopId);
  if (!c) return { ok: false, error: 'watch item or shop not found' };
  const { general } = c.settings;
  const purpose = opts.purpose ?? 'purchase';

  let tabId = opts.tabId;
  if (tabId === undefined) {
    // Open blank first, so the run exists before the product page reports itself.
    const tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    if (tab.id === undefined) return { ok: false, error: 'could not open a tab' };
    tabId = tab.id;
  }
  const run = createRun({
    id: crypto.randomUUID(),
    itemId: item.id,
    shopId: item.shopId,
    purpose,
    trigger: opts.trigger,
    policy: {
      // A site check is a dry run on top of its own guard, whatever the toggles say.
      dryRun: general.dryRun || purpose === 'healthCheck',
      autoPlaceOrder: general.autoPlaceOrder && purpose === 'purchase',
      maxPrice: item.maxPrice,
    },
    now: Date.now(),
    timeoutMs: general.runTimeoutSec * 1000,
    tabId,
  });
  await runs.save(run);
  if (purpose === 'purchase') {
    await items.update(item.id, (s) => ({
      ...s,
      status: 'RUNNING',
      lastRunId: run.id,
      nextDueAt: undefined,
      message: undefined,
    }));
  }
  log.info(
    `run ${short(run.id)} started for "${item.label}" (trigger ${opts.trigger}, ` +
      `dryRun=${general.dryRun}, autoPlace=${general.autoPlaceOrder})`,
  );
  if (opts.tabId === undefined) await chrome.tabs.update(tabId, { url: item.url });
  else if (opts.kind) await advance(run, opts.kind);
  return { ok: true, run };
}

/** Must be called with the run's tab lock held. */
async function advance(run: Run, kind: PageKind): Promise<void> {
  const tabId = run.tabId;
  const c = await contextFor(run.itemId, run.shopId);
  if (tabId === undefined || !c) {
    await finishWith(run, { type: 'ABORT', by: 'system', reason: 'watch item was deleted' });
    return;
  }
  let lastSeq = run.history.at(-1)?.seq ?? 0;
  const io: OrchestratorIO = {
    now: Date.now,
    execute: async (command) => {
      if (run.purpose === 'healthCheck') await collectPageResults(run.id, tabId);
      return executeInTab(tabId, run.id, command);
    },
    navigate: async (url) => {
      await chrome.tabs.update(tabId, { url });
    },
    persist: async (r) => {
      lastSeq = logTransitions(r, lastSeq);
      if (!(await runs.replaceIfActive(r))) throw new RunGoneError(r.id);
    },
    log,
  };
  try {
    const out = await onPageReady(run, kind, c.flow, io);
    await afterChange(run, out.run, c);
  } catch (e) {
    if (e instanceof RunGoneError) {
      log.info(`run ${short(run.id)} was stopped meanwhile; ignoring the late step result`);
      return;
    }
    throw e;
  }
}

// Selector results per page of a running site check. In memory only: a check interrupted by a
// worker restart is reported as interrupted, not resumed.
const pageResults = new Map<string, Map<string, CheckResult>>();

async function collectPageResults(runId: string, tabId: number): Promise<void> {
  try {
    const { results } = await sendToTab(tabId, 'content.check', {});
    const all = pageResults.get(runId) ?? new Map<string, CheckResult>();
    for (const r of results) all.set(r.id, betterResult(all.get(r.id), r));
    pageResults.set(runId, all);
  } catch (e) {
    log.debug('page check failed', e);
  }
}

/** Results collected during a site-check run (product page excluded: the quick check has it). */
export function healthPageResults(runId: string): CheckResult[] {
  const all = [...(pageResults.get(runId)?.values() ?? [])];
  pageResults.delete(runId);
  return all.filter((r) => !r.id.startsWith('product.'));
}

async function executeInTab(
  tabId: number,
  runId: string,
  command: StepCommand,
): Promise<StepResult> {
  try {
    return await sendToTab(tabId, 'content.step', { runId, command });
  } catch (e) {
    if (e instanceof ContentError) throw e;
    if (await tabExists(tabId)) {
      throw new NavigatedAwayError(e instanceof Error ? e.message : String(e));
    }
    throw new Error('the tab was closed', { cause: e });
  }
}

/** Logs every transition not logged yet (the run history carries sequence numbers). */
function logTransitions(r: Run, lastSeq: number): number {
  for (const h of r.history) {
    if (h.seq > lastSeq) log.info(`run ${short(r.id)}: ${h.from} → ${h.to}  [${h.event}]`);
  }
  return r.history.at(-1)?.seq ?? lastSeq;
}

// ---- ending runs ----------------------------------------------------------------------------

async function finishWith(run: Run, ev: RunEvent): Promise<void> {
  const r = transition(run, ev, Date.now());
  if (!r.ok) return;
  logTransitions(r.run, run.history.at(-1)?.seq ?? 0);
  if (!(await runs.replaceIfActive(r.run))) return;
  const c = await contextFor(run.itemId, run.shopId);
  if (c) await afterChange(run, r.run, c);
}

export async function abortRun(runId: string, reason = 'stopped by you'): Promise<boolean> {
  const run = await runs.get(runId);
  if (!run) return false;
  await tabLock(run.tabId).run(async () => {
    const cur = await runs.get(runId);
    if (cur) await finishWith(cur, { type: 'ABORT', by: 'user', reason });
  });
  return true;
}

/** Notifications + watch-item status after a state change. */
async function afterChange(prev: Run, next: Run, c: RunContext): Promise<void> {
  if (next.purpose === 'healthCheck') return; // reported by the site check itself
  const label = c.item.label;
  const tabId = next.tabId;
  const q = next.quantity;
  if (q && q.actual < q.requested && prev.quantity?.actual !== q.actual) {
    await notify(
      'info',
      `Quantity limited: ${label}`,
      `The shop accepted ${q.actual} of ${q.requested} pieces; continuing with ${q.actual}.`,
      { tabId },
    );
  }
  if (prev.state === next.state) return;
  const size = next.size ? `Size ${next.size}. ` : '';
  switch (next.state) {
    case 'STOPPED_AT_PAY': {
      const t = STOP_TEXTS[next.stopReason ?? 'autoPlaceOff'];
      await notify('readyToPay', `${t.title}: ${label}`, `${size}${t.message}`, { tabId });
      break;
    }
    case 'ORDER_SUBMITTED':
      await notify(
        'readyToPay',
        `Order submitted: ${label}`,
        'Confirm the payment in your banking app (3-D Secure).',
        { tabId },
      );
      break;
    case 'ORDER_PLACED':
      await notify(
        'success',
        `Order placed: ${label}`,
        `${size}The item was switched off in the watch list.`,
        { tabId },
      );
      break;
    case 'FAILED':
      await notify(
        'failure',
        `Failed: ${label}`,
        `${next.failure?.code}: ${next.failure?.reason}`,
        { tabId },
      );
      break;
    default:
      break;
  }

  const after = statusAfterRun(next);
  if (!after || next.purpose !== 'purchase') return;
  const polling = after.status === 'WATCHING' && hasTrigger(c.item, 'restock');
  await items.update(next.itemId, (s) => ({
    ...s,
    status: after.status === 'WATCHING' && !polling ? 'DONE' : after.status,
    message: after.message,
    nextDueAt: polling ? Date.now() + intervalSecFor(c) * 1000 : undefined,
  }));
  if (after.disableItem) {
    await settingsRepo.update((s) => ({
      ...s,
      watchList: s.watchList.map((i) => (i.id === next.itemId ? { ...i, enabled: false } : i)),
    }));
  }
  // A drop whose run found the size sold out again goes back to refreshing (overrides status).
  if (next.trigger === 'timedDrop') await dropRunEnded(next);
  await scheduleNextPoll();
}

// ---- watchdog, closed tabs, CVV -------------------------------------------------------------

export async function watchdog(): Promise<void> {
  const now = Date.now();
  for (const run of await runs.active()) {
    await tabLock(run.tabId).run(async () => {
      const cur = await runs.get(run.id);
      if (!cur) return;
      if (cur.state === 'STOPPED_AT_PAY') {
        if (now - cur.updatedAt > PARK_TTL_MS) {
          await finishWith(cur, { type: 'ABORT', by: 'system', reason: 'left at the pay step' });
        }
      } else if (cur.state === 'ORDER_SUBMITTED') {
        if (now - cur.updatedAt > SUBMIT_TTL_MS) {
          await finishWith(cur, { type: 'ABORT', by: 'system', reason: 'no confirmation seen' });
          await notify(
            'failure',
            'Order status unknown',
            'Pay was clicked but no confirmation page appeared. Check your orders in the shop.',
            { tabId: cur.tabId },
          );
        }
      } else if (now > cur.deadlineAt) {
        await finishWith(cur, {
          type: 'FAIL',
          code: 'TIMEOUT',
          reason: 'the run exceeded its time budget',
        });
      }
    });
  }
  for (const [tabId, at] of Object.entries(await probes.list())) {
    if (now - at > PROBE_TAB_TTL_MS) {
      await probes.remove(Number(tabId));
      await closeTab(Number(tabId));
    }
  }
}

export async function onTabRemoved(tabId: number): Promise<void> {
  await probes.remove(tabId);
  const run = await runs.byTab(tabId);
  if (run) {
    await tabLock(tabId).run(async () => {
      const cur = await runs.get(run.id);
      if (!cur) return;
      if (cur.state === 'STOPPED_AT_PAY') {
        await finishWith(cur, { type: 'ABORT', by: 'user', reason: 'tab closed at the pay step' });
      } else if (cur.state === 'ORDER_SUBMITTED') {
        await finishWith(cur, {
          type: 'ABORT',
          by: 'user',
          reason: 'tab closed after pay was clicked',
        });
        await notify(
          'failure',
          'Order status unknown',
          'The tab was closed after pay was clicked. Check your orders in the shop.',
        );
      } else {
        await finishWith(cur, { type: 'FAIL', code: 'TAB_CLOSED', reason: 'the tab was closed' });
      }
    });
  }
  tabLocks.delete(tabId);
}

/** CVV for a content script: only for the tab that runs this checkout, only during checkout,
 *  only if enabled for the shop, only if the vault is unlocked. */
export async function cvvForRun(runId: string, tabId: number | undefined): Promise<string | null> {
  const run = await runs.get(runId);
  if (!run || run.tabId !== tabId || (run.state !== 'CHECKOUT' && run.state !== 'READY_TO_PAY')) {
    log.warn(`CVV request rejected (run ${short(runId)}, tab ${tabId})`);
    return null;
  }
  const c = await contextFor(run.itemId, run.shopId);
  if (!c?.flow.checkout.useCvv) return null;
  const cvv = (await vault.get('cvv')) ?? null;
  log.info(
    `CVV ${cvv ? 'provided' : 'not available (vault locked or empty)'} for run ${short(runId)}`,
  );
  return cvv;
}
