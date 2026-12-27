// Runs the site compatibility checks (judging and reporting: core/health.ts, measuring:
// dom/check.ts in the page).
//
// quick: reference product in a background tab, every product-page selector + stock endpoint.
// full:  quick, then a real run on the reference product up to the pay button (never clicked:
//        purpose "healthCheck" is refused by flow.stopReason), then its item is removed again.

import type { AnyShopAdapter } from '../core/adapter';
import { isTargetLine, sameProduct } from '../core/cart';
import { isTerminal, type Run } from '../core/fsm';
import {
  checkState,
  compareFingerprints,
  overallOf,
  PAGE_LOAD_CHECK,
  resultsFromRun,
  type CheckResult,
  type CheckState,
  type HealthLevel,
  type HealthReport,
  type SiteFingerprint,
} from '../core/health';
import type { Settings } from '../core/settings/schema';
import type { CartTarget } from '../core/types';
import { getAdapter, shopSettingsOf } from '../shops/registry';
import { notify } from './notifications';
import { withProbeTab } from './probe-tab';
import { abortRun, healthItem, healthPageResults, startRun } from './runtime';
import { drops, health, log, runs, settingsRepo } from './services';
import { closeTab, sendToTab } from './tabs';
import { reconcile } from './watcher';

export const HEALTH_ALARM = 'qs-health';
/** How often to look whether an automatic check is due (cheap: only reads storage). */
const HEALTH_ALARM_MIN = 5;

let running = false;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const result = (
  id: string,
  title: string,
  status: CheckResult['status'],
  message: string,
): CheckResult => ({ id, title, status, message });

// ---- when to check ----------------------------------------------------------------------------

export interface ShopGate {
  /** For arming: "ok" if you switched the gate off. */
  gate: CheckState;
  /** An automatic check should run now. */
  checkDue: boolean;
}

export async function gateFor(adapter: AnyShopAdapter, settings: Settings): Promise<ShopGate> {
  const { requireHealthCheck: required, healthCheckEveryHours: everyHours } = settings.general;
  const state = checkState(await health.get(adapter.id), {
    referenceUrl: adapter.referenceProduct(shopSettingsOf(adapter, settings))?.url ?? null,
    manifestVersion: adapter.selectors.version,
    everyHours,
    now: Date.now(),
  });
  // While a check is running (e.g. you pressed Start after a failed one), wait for its verdict.
  const gate = state === 'failed' && running ? 'due' : state;
  return {
    gate: required ? gate : 'ok',
    checkDue: state === 'due' && (required || everyHours > 0),
  };
}

/** Starts an automatic quick check in the background, unless something more important is going
 *  on (then the health alarm tries again). Returns whether one was started. */
export async function autoCheck(shopId: string): Promise<boolean> {
  const busy = (await runs.active()).length > 0 || Object.keys(await drops.all()).length > 0;
  if (busy || running) return false;
  runCheck(shopId, 'quick', 'auto').catch((e: unknown) => log.error('site check failed', e));
  return true;
}

export async function syncHealthAlarm(needed: boolean): Promise<void> {
  if (!needed) await chrome.alarms.clear(HEALTH_ALARM);
  else if (!(await chrome.alarms.get(HEALTH_ALARM))) {
    await chrome.alarms.create(HEALTH_ALARM, { periodInMinutes: HEALTH_ALARM_MIN });
  }
}

// ---- running a check ------------------------------------------------------------------------

export async function runCheck(
  shopId: string,
  level: HealthLevel,
  trigger: HealthReport['trigger'],
): Promise<HealthReport> {
  const adapter = getAdapter(shopId);
  if (!adapter) throw new Error(`unknown shop "${shopId}"`);
  if (running) throw new Error('a site check is already running');
  if (level === 'full') {
    if ((await runs.active()).length) throw new Error('a purchase run is in progress');
    if (Object.keys(await drops.all()).length) throw new Error('a timed drop is in progress');
  }
  running = true;
  const startedAt = Date.now();
  const stage = (s: string) => health.setActive({ shopId, level, startedAt, stage: s });
  try {
    await stage('product page');
    const { settings } = await settingsRepo.load();
    const shop = shopSettingsOf(adapter, settings);
    const ref = adapter.referenceProduct(shop);
    if (!ref) throw new Error('no reference product configured (Options → shop settings)');

    const quick = await quickResults(adapter, shop, ref);
    const make = (lvl: HealthLevel, results: CheckResult[]): HealthReport => ({
      shopId,
      level: lvl,
      trigger,
      startedAt,
      durationMs: Date.now() - startedAt,
      extensionVersion: chrome.runtime.getManifest().version,
      manifestVersion: adapter.selectors.version,
      manifestStatus: adapter.selectors.status,
      lastVerified: adapter.selectors.lastVerified,
      url: ref.url,
      results,
      overall: overallOf(results),
    });
    const quickReport = make('quick', quick.results);
    const before = await health.get(shopId);
    await health.update(shopId, (h) => ({
      ...h,
      quick: quickReport,
      // A usable site right now is the new baseline; a failing one keeps the old for reference.
      ...(quickReport.overall !== 'fail' && quick.fingerprint
        ? { baseline: quick.fingerprint, change: undefined }
        : {}),
    }));
    let report = quickReport;
    if (level === 'full') {
      const flow =
        quickReport.overall === 'fail'
          ? [result('flow', 'Full check', 'skip', 'not started: the quick check failed')]
          : await fullResults(adapter, shop, ref, stage);
      report = make('full', [...quick.results, ...flow]);
      await health.update(shopId, (h) => ({ ...h, full: report }));
    }
    log.info(`site check (${level}) ${shopId}: ${report.overall}`);
    if (report.overall === 'fail' && (trigger === 'manual' || before?.quick?.overall !== 'fail')) {
      const first = report.results.find((r) => r.status === 'fail');
      await notify(
        'failure',
        `Site check failed: ${adapter.displayName}`,
        `${first?.title ?? 'check'}: ${first?.message ?? ''}` +
          (settings.general.requireHealthCheck ? ' Watching is off until a check passes.' : ''),
      );
    }
    return report;
  } finally {
    running = false;
    await health.setActive(null);
    await reconcile();
  }
}

type Reference = { url: string; size: string };

async function quickResults(
  adapter: AnyShopAdapter,
  shop: unknown,
  ref: Reference,
): Promise<{ results: CheckResult[]; fingerprint?: SiteFingerprint | undefined }> {
  const results: CheckResult[] = [];
  let fingerprint: SiteFingerprint | undefined;
  try {
    await withProbeTab(ref.url, async (tabId, kind) => {
      if (kind !== 'product') {
        results.push(
          result(PAGE_LOAD_CHECK, 'Reference product page', 'fail', `opened a "${kind}" page`),
        );
        return;
      }
      const r = await sendToTab(tabId, 'content.check', { size: ref.size || undefined });
      results.push(...r.results);
      fingerprint = r.fingerprint;
    });
  } catch (e) {
    results.push(result(PAGE_LOAD_CHECK, 'Reference product page', 'fail', errText(e)));
  }
  results.push(await apiResult(adapter, shop, ref));
  return { results, fingerprint };
}

async function apiResult(
  adapter: AnyShopAdapter,
  shop: unknown,
  ref: Reference,
): Promise<CheckResult> {
  const title = 'JSON stock endpoint';
  const product = adapter.parseProductRef(new URL(ref.url));
  if (!adapter.stockApi || !product) return result('api', title, 'skip', 'not used by this shop');
  const used = adapter.useStockApi(shop);
  const r = await adapter.stockApi.fetchStock({ url: ref.url, ref: product }, shop);
  if (r.ok && r.value.length) {
    const note = used ? '' : ' (switched off: you can turn it on in the shop settings)';
    return result('api', title, 'pass', `valid response, ${r.value.length} sizes${note}`);
  }
  const why = r.ok
    ? 'valid response, but no sizes in it'
    : r.error.kind === 'http'
      ? `HTTP ${r.error.status}`
      : `${r.error.kind}: ${r.error.message}`;
  // Not fatal even when used: stock checks fall back to reading the page.
  return used
    ? result('api', title, 'warn', `${why}. Stock checks fall back to the page.`)
    : result('api', title, 'skip', `${why} (endpoint is switched off, not needed)`);
}

async function fullResults(
  adapter: AnyShopAdapter,
  shop: unknown,
  ref: Reference,
  stage: (s: string) => Promise<void>,
): Promise<CheckResult[]> {
  const product = adapter.parseProductRef(new URL(ref.url));
  if (!product) return [result('flow', 'Full check', 'fail', 'reference URL is not a product')];
  if (!ref.size) {
    return [result('flow', 'Full check', 'fail', 'set a reference size in the shop settings')];
  }

  // The cart must be readable (else we couldn't clean up) and must not hold the product yet.
  await stage('cart (before)');
  const cartUrl = adapter.cartUrl(shop);
  const readCart = () =>
    withProbeTab(cartUrl, (tabId) => sendToTab(tabId, 'content.cart', {})).then((r) => r.lines);
  let before;
  try {
    before = await readCart();
  } catch (e) {
    return [result('cart.before', 'Cart before the check', 'fail', errText(e))];
  }
  if (before === null) {
    return [
      result(
        'cart.before',
        'Cart before the check',
        'fail',
        'the cart page could not be read, so the test item could not be removed again; nothing was added',
      ),
    ];
  }
  if (before.some((l) => l.ref && sameProduct(l.ref, product))) {
    return [
      result(
        'cart.before',
        'Cart before the check',
        'fail',
        'the reference product is already in your cart; remove it first (nothing was changed)',
      ),
    ];
  }

  await stage('buying flow (stops before paying)');
  const item = healthItem(adapter, shop);
  const started = item
    ? await startRun(item, { trigger: 'healthCheck', purpose: 'healthCheck' })
    : { ok: false as const, error: 'no reference product' };
  if (!started.ok) return [result('flow', 'Full check', 'fail', started.error)];
  const run = await waitForRunEnd(started.run);
  const results = [...healthPageResults(run.id), ...resultsFromRun(run)];
  await abortRun(run.id, 'site check finished');

  // From SIZE_SELECTED on, the item may be in the cart (even if the add wasn't confirmed).
  if (run.history.some((h) => h.to === 'SIZE_SELECTED')) {
    await stage('removing the test item');
    results.push(await cleanup(cartUrl, { ref: product, size: run.size ?? ref.size }));
  }
  if (run.tabId !== undefined && overallOf(results) !== 'fail') await closeTab(run.tabId);
  return results;
}

/** Polls storage until the run parks at pay or ends (each poll also keeps the worker alive). */
async function waitForRunEnd(run: Run): Promise<Run> {
  let cur = run;
  for (;;) {
    const active = await runs.get(run.id);
    if (!active) return (await runs.recent()).find((r) => r.id === run.id) ?? cur;
    cur = active;
    if (cur.state === 'STOPPED_AT_PAY' || isTerminal(cur.state)) return cur;
    await new Promise((r) => setTimeout(r, 500)); // the watchdog enforces the run's time budget
  }
}

async function cleanup(cartUrl: string, target: CartTarget): Promise<CheckResult> {
  const title = 'Test item removed from the cart';
  try {
    const lines = await withProbeTab(cartUrl, (tabId) =>
      sendToTab(tabId, 'content.cart', { remove: target }),
    ).then((r) => r.lines);
    if (lines && !lines.some((l) => isTargetLine(l, target))) {
      return result('cart.cleanup', title, 'pass', 'removed');
    }
    return result('cart.cleanup', title, 'fail', 'still in your cart: please remove it yourself');
  } catch (e) {
    return result('cart.cleanup', title, 'fail', `${errText(e)}. Please check your cart yourself.`);
  }
}

// ---- change detection, interrupted checks ---------------------------------------------------

const CHANGE_COOLDOWN_MS = 3_600_000;

/** A product page you visited reported its fingerprint. */
export async function onFingerprint(tabId: number, shopId: string, fp: SiteFingerprint) {
  // Drop tabs reload constantly and may show error pages; runs verify their own steps.
  if ((await drops.byTab(tabId)) || (await runs.byTab(tabId))) return;
  const h = await health.get(shopId);
  if (!h?.baseline || !h.quick) return;
  const diff = compareFingerprints(h.baseline, fp);
  if (!diff || h.change?.kind === 'structure' || h.change?.kind === diff.kind) return;
  // Right after a check, a differing page is an odd product rather than a new site version.
  if (diff.kind === 'structure' && Date.now() - h.quick.startedAt < CHANGE_COOLDOWN_MS) return;
  await health.update(shopId, (cur) => ({ ...cur, change: { ...diff, at: Date.now() } }));
  log.info(`${shopId}: ${diff.details}`);
  if (diff.kind === 'structure') {
    await notify('info', 'Site updated: re-run the check', `${shopId}: ${diff.details}`);
    await reconcile(); // the gate is now "due": runs a quick check
  }
}

/** Start-up: a check that was running when the browser/worker stopped can't be resumed. */
export async function recoverInterruptedCheck(): Promise<void> {
  const a = await health.active();
  if (!a) return;
  await health.setActive(null);
  log.warn(`site check (${a.level}) was interrupted at: ${a.stage}`);
  for (const r of await runs.active()) {
    if (r.purpose === 'healthCheck') await abortRun(r.id, 'site check interrupted');
  }
  if (a.level === 'full') {
    await notify(
      'failure',
      'Site check interrupted',
      `It stopped at "${a.stage}". The test item may still be in your cart: please check.`,
    );
  }
}
