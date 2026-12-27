// Content script: injected into shop pages (manifest "content_scripts"). It lives in an
// "isolated world": it shares the page's DOM but not the page's JavaScript variables.
// A fresh instance starts on every page load, so it keeps no state: it reports which page it
// is on and executes single commands sent by the background (the orchestrator).

import type { AnyShopAdapter, PageDriver } from '../core/adapter';
import { consoleSink, Logger, type LogLevel } from '../core/log';
import {
  sendToBackground,
  type ContentMessageMap,
  type ContentMessageType,
} from '../core/messages';
import { Redactor } from '../core/redact';
import { pageGroupOf } from '../core/selectors';
import { normalizeSettings } from '../core/settings/load';
import type { StepCommand } from '../core/steps';
import { executeStep } from '../core/steps';
import type { PageKind, SizeOption } from '../core/types';
import { captureHtml } from '../dom/capture';
import { STOP_TEXTS } from '../core/stop-reasons';
import { checkSelectors, siteFingerprint } from '../dom/check';
import { highlight } from '../dom/highlight';
import { waitForQuiet } from '../dom/wait';
import { isTargetLine } from '../core/cart';
import type { CheckResult } from '../core/health';
import { pickSize } from '../core/sizes';
import { probeSelectors } from '../dom/probe';
import { findAdapter, shopSettingsOf } from '../shops/registry';
import { KEYS } from '../storage/keys';

const URL_POLL_MS = 500;
const SPA_SETTLE_MS = 300;
/** After a step that should navigate: if the URL is still the same after this long, report the
 *  page again (single-page checkouts change the step without changing the URL). */
const NUDGE_AFTER_MS = 8000;

const adapter = findAdapter(location.href);
if (adapter) start(adapter);

function start(adapter: AnyShopAdapter): void {
  const redactor = new Redactor();
  let level: LogLevel = 'info';
  const log = new Logger({
    scope: `content:${adapter.id}`,
    sinks: [consoleSink],
    redactor,
    level: () => level,
  });

  const loadContext = async () => {
    const raw: unknown = (await chrome.storage.local.get(KEYS.settings))[KEYS.settings];
    const { settings } = normalizeSettings(raw); // read-only here; the background owns writes
    level = settings.general.logLevel;
    return { settings, shop: shopSettingsOf(adapter, settings) };
  };
  let context = loadContext();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[KEYS.settings]) context = loadContext();
  });

  const driver = async (timeoutMs?: number): Promise<PageDriver> => {
    const { settings, shop } = await context;
    return adapter.createDriver(document, shop, {
      log,
      stepTimeoutMs: timeoutMs ?? settings.general.stepTimeoutSec * 1000,
    });
  };
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  const detect = async (): Promise<PageKind> => (await driver()).detectPage();

  installContentRouter(
    {
      'content.detect': async () => ({ url: location.href, kind: await detect() }),

      'content.step': async ({ runId, command }) => {
        const result = await executeStep(await driver(), command, {
          getCvv: async () => {
            const { cvv } = await sendToBackground('vault.cvv', { runId });
            if (cvv) redactor.addSecret(cvv); // never let it reach a log line
            return cvv;
          },
          highlight: (el) => highlight(el, stopMessage(command)),
          log,
        });
        if (result.expectNavigation) nudgeIfNoNavigation();
        return result;
      },

      'content.sizes': async ({ timeoutMs }) => {
        const d = await driver(timeoutMs);
        return { info: await d.getProductInfo(), sizes: await d.getSizes({ allowOpen: true }) };
      },

      // Timed drop: the page itself times the reload, so the background can sleep between page
      // loads. In the smoke test the shop sees the request ~0.6 s after the drop time.
      'content.reloadAt': ({ at }) => {
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(() => location.reload(), Math.max(0, at - Date.now()));
        return Promise.resolve({});
      },

      'content.check': async ({ size }) => {
        const kind = await detect();
        const group = pageGroupOf(kind);
        const page = group && adapter.selectors.pages[group];
        if (!group || !page) return { kind, results: [] };
        const { shop } = await context;
        const texts = adapter.localeTexts(shop);
        const mask = group !== 'product';
        const check = (keys: (k: string) => boolean) =>
          checkSelectors(group, page, document, texts, { mask, keys });
        const afterSizes = (k: string) => page[k]?.revealedBy === 'sizes';
        const d = await driver();
        if (kind === 'product')
          await d.getProductInfo().catch(() => undefined); // wait for it
        else if (kind === 'cart') await d.readCart().catch(() => undefined);
        await waitForQuiet(document.body, { quietMs: 300, maxMs: 3000 });
        const results = check((k) => !afterSizes(k));
        if (kind !== 'product') return { kind, results };

        const fingerprint = siteFingerprint(page, document, texts);
        const title = 'sizes can be read';
        try {
          const sizes = await d.getSizes({ allowOpen: true });
          results.push(...check(afterSizes), sizesResult(sizes, size, title));
        } catch (e) {
          results.push(...check(afterSizes), {
            id: 'product.sizes',
            title,
            status: 'fail',
            message: e instanceof Error ? e.message : String(e),
          });
        }
        return { kind, results, fingerprint };
      },

      'content.cart': async ({ remove }) => {
        const d = await driver();
        const lines = await d.readCart();
        if (!remove || !lines?.some((l) => isTargetLine(l, remove))) return { lines };
        await d.removeFromCart(remove);
        return { lines: await d.readCart() };
      },

      'content.probe': async () => {
        const kind = await detect();
        const group = pageGroupOf(kind);
        const page = (group && adapter.selectors.pages[group]) || {};
        const { shop } = await context;
        return {
          url: location.href,
          kind,
          manifestVersion: adapter.selectors.version,
          entries: probeSelectors(page, document, adapter.localeTexts(shop), {
            mask: group !== 'product',
          }),
        };
      },

      'content.capture': async ({ mask }) => {
        const kind = await detect();
        // Default: mask everything except product pages (cart/checkout show personal data).
        const doMask = mask ?? kind !== 'product';
        const html = captureHtml(document, { mask: doMask, note: `page kind: ${kind}` });
        return { url: location.href, kind, masked: doMask, bytes: html.length, html };
      },
    },
    log,
  );

  // Report the page now, and again whenever the URL changes without a reload (single-page
  // app navigation via history.pushState doesn't reload the content script).
  let lastUrl = '';
  const reportFingerprint = async () => {
    const page = adapter.selectors.pages.product;
    if (!page) return;
    await waitForQuiet(document.body, { quietMs: 1000, maxMs: 8000 });
    const { shop } = await context;
    const fingerprint = siteFingerprint(page, document, adapter.localeTexts(shop));
    await sendToBackground('page.fingerprint', { shopId: adapter.id, fingerprint }).catch(
      () => undefined, // only used for a "site updated" hint
    );
  };
  const report = async () => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    try {
      const kind = await detect();
      await sendToBackground('page.ready', { url: location.href, kind });
      if (kind === 'product') void reportFingerprint();
    } catch (e) {
      log.debug('page report failed (background starting?)', e);
      lastUrl = ''; // retry on next tick
    }
  };
  void report();

  let unloading = false;
  addEventListener('beforeunload', () => (unloading = true));
  const nudgeIfNoNavigation = () => {
    const urlAtStep = location.href;
    setTimeout(() => {
      if (unloading || location.href !== urlAtStep) return;
      log.debug('no navigation after the step; reporting the page again');
      lastUrl = '';
      void report();
    }, NUDGE_AFTER_MS);
  };

  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  setInterval(() => {
    if (location.href !== lastUrl) {
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => void report(), SPA_SETTLE_MS);
    }
  }, URL_POLL_MS);
  // Back/forward cache restores a page without re-running the content script.
  addEventListener('pageshow', (e) => {
    if (e.persisted) {
      lastUrl = '';
      void report();
    }
  });
}

/** Verdict on the sizes a driver read, and on the configured reference size. */
function sizesResult(sizes: SizeOption[], want: string | undefined, title: string): CheckResult {
  const list = sizes.map((s) => `${s.label}${s.available ? '' : ' (sold out)'}`).join(', ');
  const base = { id: 'product.sizes', title, found: list };
  if (!sizes.length) return { ...base, status: 'fail', message: 'no sizes found' };
  if (!sizes.some((s) => s.available)) {
    return { ...base, status: 'warn', message: 'every size is sold out: pick another product' };
  }
  if (want && !pickSize([want], sizes)) {
    return { ...base, status: 'warn', message: `reference size "${want}" is not available` };
  }
  return { ...base, status: 'pass', message: `${sizes.length} sizes` };
}

function stopMessage(command: StepCommand): string {
  if (command.type !== 'stopAtPay') return 'QuickSnipe';
  const t = STOP_TEXTS[command.reason];
  return `QuickSnipe · ${t.title}. ${t.message}`;
}

type ContentHandlers = {
  [K in ContentMessageType]: (
    req: ContentMessageMap[K]['req'],
  ) => Promise<ContentMessageMap[K]['res']>;
};

/** Accepts commands only from this extension's background (no tab = not another page). */
function installContentRouter(handlers: ContentHandlers, log: Logger): void {
  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (typeof msg !== 'object' || msg === null) return false;
    const type = (msg as { type?: unknown }).type;
    if (typeof type !== 'string' || !(type in handlers)) return false;
    const handler = handlers[type as ContentMessageType] as (r: unknown) => Promise<unknown>;
    handler(msg).then(
      (data) => sendResponse({ ok: true, data }),
      (e: unknown) => {
        const error = e instanceof Error ? e.message : String(e);
        log.warn(`${type} failed: ${error}`);
        sendResponse({ ok: false, error });
      },
    );
    return true;
  });
}
