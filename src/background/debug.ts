// `qs` debug handle for the service-worker DevTools console (brave://extensions → QuickSnipe →
// "service worker"). Until the popup/options UI exists, this is how you drive the extension.
// Type `qs.help()` for the list. Output is redacted like the logs.

import { createRun, transitionAll, type RunEvent } from '../core/fsm';
import { reportToMarkdown, type HealthLevel } from '../core/health';
import {
  WatchItemSchema,
  type GeneralSettings,
  type TriggerKind,
  type WatchItem,
} from '../core/settings/schema';
import { readShopSettings, writeShopSettings } from '../core/settings/shop';
import { findAdapter, getAdapter, SHOPS } from '../shops/registry';
import { runCheck } from './health';
import { abortRun, startRun } from './runtime';
import { health, items, logBuffer, redactor, runs, settingsRepo, vault } from './services';
import { sendToTab } from './tabs';
import { arm, checkNow, pause } from './watcher';

/* eslint-disable no-console -- this module exists to print to the console */

/** The shop tab you're looking at (or the most recently used one). */
async function shopTab(): Promise<number> {
  const tabs = await chrome.tabs.query({ url: SHOPS.flatMap((a) => [...a.hostPatterns]) });
  const pick =
    tabs.find((t) => t.active) ??
    [...tabs].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  if (pick?.id === undefined) throw new Error('Open a shop page (e.g. a Zara product page) first.');
  return pick.id;
}

async function findItem(idOrLabel: string): Promise<WatchItem> {
  const { settings } = await settingsRepo.load();
  const item = settings.watchList.find(
    (i) => i.id === idOrLabel || i.id.startsWith(idOrLabel) || i.label === idOrLabel,
  );
  if (!item) throw new Error(`no watch item "${idOrLabel}" (see qs.items())`);
  return item;
}

const HELP = `
QuickSnipe debug commands (await the async ones):
  Pages (uses the shop tab you're looking at):
    await qs.probe()               which selectors match on the current page
    copy(JSON.stringify(await qs.probe(), null, 1))   … copied, to send
    copy(await qs.capture())       copy a cleaned HTML snapshot (text masked except product pages)
    copy(await qs.capture(false))  … without masking (only for pages without personal data!)
    await qs.sizes()               read name, price and sizes like a stock check would
  Watch list:
    await qs.addItem(url, ['M','L'], { triggers: ['restock','onPageOpen'], maxPrice: 1000 })
    await qs.addItem(url, ['M'], { drop: { at: '2026-12-31T15:00' } })   timed drop
    await qs.items()               list items + status
    await qs.removeItem(id)
    await qs.arm(id) / qs.pause(id) / qs.checkNow(id) / qs.start(id)
  Site check (set the reference product first):
    await qs.setShop('zara', { referenceProductUrl: '<url>', referenceSize: 'M' })
    await qs.check()               quick check (product page, in a background tab)
    await qs.check('zara', 'full') real walk to the pay button (never pays), then cleans the cart
    copy(await qs.report())        last report as Markdown
  Runs:
    await qs.runs()                active + recent runs (with transition history)
    await qs.abort()               stop all active runs (or qs.abort(runId))
  Settings:
    await qs.settings()
    await qs.set({ dryRun: true, autoPlaceOrder: false, pollIntervalSec: 60, logLevel: 'debug' })
    await qs.setShop('zara', { baseUrl: 'https://www.zara.com/sk/sk/' })
  Vault: qs.vault.status() / create(pw, cvv) / unlock(pw) / lock() / destroy() / hasCvv()
  Other: qs.logs(50) · qs.storage() · qs.demoRun()
`;

export const debugApi = {
  help: () => console.info(HELP),

  // ---- pages ----
  probe: async () => {
    const r = await sendToTab(await shopTab(), 'content.probe', {});
    console.table(
      r.entries.map((e) => ({
        key: e.key,
        ok: e.count > 0 ? '✓' : e.optional ? '–' : '✗',
        candidate: e.candidateIndex,
        count: e.count,
        visible: e.visibleCount,
        selector: e.selectorUsed ?? '',
        text: e.sampleText ?? '',
      })),
    );
    return r; // copy(JSON.stringify(await qs.probe(), null, 1)) to send it
  },
  capture: async (mask?: boolean) => {
    const r = await sendToTab(await shopTab(), 'content.capture', { mask });
    console.info(
      `Captured "${r.kind}" page: ${Math.round(r.bytes / 1024)} kB, text masked: ${r.masked}. ` +
        'Wrap in copy(…) to put it on the clipboard.',
    );
    return r.html;
  },
  sizes: async () => sendToTab(await shopTab(), 'content.sizes', {}),

  // ---- watch list ----
  addItem: async (
    url: string,
    sizes: string[],
    opts: {
      quantity?: number;
      maxPrice?: number;
      triggers?: Exclude<TriggerKind, 'timedDrop'>[];
      label?: string;
      /** Timed drop: { at: '2026-12-31T15:00', leadSec?, refreshSec?, windowMin? } (local time). */
      drop?: { at: string | number; leadSec?: number; refreshSec?: number; windowMin?: number };
    } = {},
  ) => {
    const at = opts.drop && new Date(opts.drop.at).getTime();
    if (opts.drop && !Number.isFinite(at)) throw new Error('drop.at is not a date');
    const adapter = findAdapter(url);
    if (!adapter) throw new Error('no shop adapter for this URL');
    const u = new URL(url);
    const ref = adapter.parseProductRef(u);
    if (!ref) throw new Error('not a product URL');
    const item = WatchItemSchema.parse({
      id: crypto.randomUUID(),
      shopId: adapter.id,
      url,
      product: ref,
      label: opts.label ?? adapter.labelFromUrl(u),
      sizes,
      quantity: opts.quantity ?? 1,
      maxPrice: opts.maxPrice,
      triggers: [
        ...(opts.triggers ?? (opts.drop ? [] : ['restock'])).map((kind) => ({ kind })),
        ...(opts.drop ? [{ ...opts.drop, kind: 'timedDrop', at }] : []),
      ],
      createdAt: Date.now(),
    });
    await settingsRepo.update((s) => ({ ...s, watchList: [...s.watchList, item] }));
    return item;
  },
  items: async () => {
    const { settings } = await settingsRepo.load();
    const st = await items.all();
    console.table(
      settings.watchList.map((i) => ({
        id: i.id.slice(0, 8),
        label: i.label,
        sizes: i.sizes.join(' > '),
        triggers: i.triggers.map((t) => t.kind).join(', '),
        enabled: i.enabled,
        status: st[i.id]?.status ?? '?',
        next: st[i.id]?.nextDueAt ? new Date(st[i.id]?.nextDueAt ?? 0).toLocaleTimeString() : '',
        message: st[i.id]?.message ?? '',
      })),
    );
    return settings.watchList;
  },
  removeItem: async (id: string) => {
    const item = await findItem(id);
    await settingsRepo.update((s) => ({
      ...s,
      watchList: s.watchList.filter((i) => i.id !== item.id),
    }));
  },
  arm: async (id: string) => arm((await findItem(id)).id),
  pause: async (id: string) => pause((await findItem(id)).id),
  checkNow: async (id: string) => checkNow((await findItem(id)).id),
  start: async (id: string) => startRun(await findItem(id), { trigger: 'manual' }),

  // ---- site check ----
  check: async (shopId = 'zara', level: HealthLevel = 'quick') => {
    const r = await runCheck(shopId, level, 'manual');
    console.table(r.results.map(({ id, status, message }) => ({ id, status, message })));
    return r.overall;
  },
  report: async (shopId = 'zara', level: HealthLevel = 'quick') => {
    const h = await health.get(shopId);
    const r = h?.[level];
    return r ? reportToMarkdown(r, h?.change) : `no ${level} check has run yet`;
  },

  // ---- runs ----
  runs: async () => ({ active: await runs.active(), recent: await runs.recent() }),
  abort: async (runId?: string) => {
    const ids = runId ? [runId] : (await runs.active()).map((r) => r.id);
    for (const id of ids) await abortRun(id);
    return ids.length;
  },

  // ---- settings ----
  settings: () => settingsRepo.load(),
  set: (patch: Partial<GeneralSettings>) =>
    settingsRepo.update((s) => ({ ...s, general: { ...s.general, ...patch } })),
  setShop: async (shopId: string, patch: Record<string, unknown>) => {
    const adapter = getAdapter(shopId);
    if (!adapter) throw new Error(`unknown shop "${shopId}"`);
    return settingsRepo.update((s) => {
      const cur = readShopSettings(s, shopId, adapter.settings.schema).value as Record<
        string,
        unknown
      >;
      return writeShopSettings(s, shopId, adapter.settings.schema, { ...cur, ...patch });
    });
  },

  // ---- vault ----
  vault: {
    status: () => vault.status(),
    create: (password: string, cvv?: string) => vault.create(password, cvv ? { cvv } : {}),
    unlock: (password: string) => vault.unlock(password),
    lock: () => vault.lock(),
    destroy: () => vault.destroy(),
    /** Only tells you whether a CVV is available, never the value. */
    hasCvv: async () => (await vault.get('cvv')) !== undefined,
  },

  // ---- other ----
  logs: (n = 50) => logBuffer.toArray().slice(-n),
  /** Raw storage contents, redacted (the decrypted vault shows as [REDACTED]). */
  storage: async () =>
    redactor.value({
      local: await chrome.storage.local.get(null),
      session: await chrome.storage.session.get(null),
    }),
  /** Walks the state machine through a happy path and prints the transition history. */
  demoRun: () => {
    const now = Date.now();
    const run = createRun({
      id: 'demo',
      itemId: 'demo-item',
      shopId: 'zara',
      purpose: 'purchase',
      trigger: 'manual',
      policy: { dryRun: true, autoPlaceOrder: false },
      now,
      timeoutMs: 240_000,
    });
    const events: RunEvent[] = [
      { type: 'PAGE', kind: 'product' },
      { type: 'PRODUCT_OK', price: { amount: 799, currency: 'CZK' } },
      { type: 'SIZE_SELECTED', size: 'M' },
      { type: 'ADDED_TO_CART' },
      { type: 'PAGE', kind: 'cart' },
      { type: 'CHECKOUT_REQUESTED' },
      { type: 'PAGE', kind: 'checkout-delivery' },
      { type: 'STEP_DONE', step: 'delivery', status: 'done' },
      { type: 'CONTINUED' },
      { type: 'PAGE', kind: 'checkout-payment' },
      { type: 'STEP_DONE', step: 'payment', status: 'done' },
      { type: 'PAY_READY' },
      { type: 'STOPPED_AT_PAY', reason: 'dryRun' },
    ];
    const { run: end, errors } = transitionAll(run, events, now);
    console.table(end.history.map((h) => ({ from: h.from, to: h.to, event: h.event })));
    return { finalState: end.state, errors };
  },
};
