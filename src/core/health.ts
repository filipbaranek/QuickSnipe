// Site compatibility check, pure part: judging what the page-side checker measured, the overall
// result, change detection, the arming gate and the copyable report. No DOM, no chrome.*.

import { parsePrice } from './price';
import { maskText } from './redact';
import type { Run } from './fsm';
import type { SelectorSpec } from './selectors';
import { looksLikeSize } from './sizes';

/** skip = not applicable or not reached (grey in the UI). */
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'skip';
export type HealthLevel = 'quick' | 'full';

export interface CheckResult {
  id: string;
  status: CheckStatus;
  title: string;
  message: string;
  selectorUsed?: string | undefined;
  /** What was found instead (masked on cart/checkout pages). */
  found?: string | undefined;
  /** Surrounding HTML, cleaned (and masked on cart/checkout pages). */
  snippet?: string | undefined;
}

export interface SiteFingerprint {
  buildId?: string | undefined;
  /** JS bundle file names: change with every deploy, informational only. */
  bundles: string[];
  /** Stable selector key → index of the candidate that matched (-1 = none). */
  structure: Record<string, number>;
}

export interface HealthReport {
  shopId: string;
  level: HealthLevel;
  trigger: 'manual' | 'auto';
  startedAt: number;
  durationMs: number;
  extensionVersion: string;
  manifestVersion: number;
  manifestStatus: string;
  lastVerified: string;
  /** Reference product the check ran on. */
  url: string;
  results: CheckResult[];
  overall: 'pass' | 'warn' | 'fail';
}

export interface SiteChange {
  kind: 'bundles' | 'structure';
  at: number;
  details: string;
}

/** Everything stored per shop. */
export interface ShopHealth {
  quick?: HealthReport | undefined;
  full?: HealthReport | undefined;
  /** Fingerprint at the last check that didn't fail. */
  baseline?: SiteFingerprint | undefined;
  change?: SiteChange | undefined;
}

// ---- judging one selector -------------------------------------------------------------------

export interface ElementFacts {
  count: number;
  visibleCount: number;
  candidateIndex: number;
  selectorUsed?: string | undefined;
  /** Raw texts of the visible matches (masked only in the output). */
  texts: string[];
  /** The first visible match is enabled. */
  enabled: boolean;
  /** Text matches the expected words (true if the spec doesn't ask). */
  textOk: boolean;
  snippet?: string | undefined;
}

export function judgeSelector(
  id: string,
  spec: SelectorSpec,
  f: ElementFacts,
  mask: boolean,
): CheckResult {
  const show = (s: string) => (mask ? maskText(s) : s).slice(0, 80);
  const e = spec.expect ?? {};
  const base = { id, title: spec.description, selectorUsed: f.selectorUsed };
  const sample = f.texts.find(Boolean);
  const bad = (status: 'fail' | 'warn', message: string): CheckResult => ({
    ...base,
    // A problem with an optional element never fails the check.
    status: spec.optional ? 'warn' : status,
    message,
    found: sample ? show(sample) : undefined,
    snippet: f.snippet,
  });

  if (f.count === 0) {
    return spec.optional
      ? { ...base, status: 'skip', message: 'optional, not on this page' }
      : bad('fail', `not found (tried ${spec.css.length} selectors)`);
  }
  if (e.visible && f.visibleCount === 0) return bad('fail', 'found, but not visible');
  if (e.count === 'one' && f.visibleCount > 1) {
    return bad('fail', `ambiguous: ${f.visibleCount} visible matches, expected one`);
  }
  if (e.enabled && !f.enabled) return bad('fail', 'found, but disabled');
  if (e.textKey && !f.textOk) return bad('fail', 'unexpected text');
  if (e.looksLike) {
    const ok = f.texts.filter((t) =>
      e.looksLike === 'size'
        ? looksLikeSize(t)
        : e.looksLike === 'price'
          ? parsePrice(t) !== null
          : t.length > 0,
    ).length;
    const what = e.looksLike === 'nonEmpty' ? 'text' : `a ${e.looksLike}`;
    if (ok === 0) return bad('fail', `content doesn't look like ${what}`);
    if (e.looksLike === 'size' && ok < f.texts.length) {
      return bad('warn', `${f.texts.length - ok} of ${f.texts.length} don't look like a size`);
    }
  }
  if (f.candidateIndex > 0) {
    return {
      ...base,
      status: 'warn',
      message: `works, but only through fallback selector #${f.candidateIndex + 1}`,
      found: sample ? show(sample) : undefined,
    };
  }
  return { ...base, status: 'pass', message: 'ok', found: sample ? show(sample) : undefined };
}

export function overallOf(results: readonly CheckResult[]): HealthReport['overall'] {
  if (results.length === 0 || results.some((r) => r.status === 'fail')) return 'fail';
  return results.some((r) => r.status === 'warn') ? 'warn' : 'pass';
}

// ---- full check: results from the run -------------------------------------------------------

/** Turns a finished health-check run into one result per step of the flow. */
export function resultsFromRun(run: Run): CheckResult[] {
  const reached = (s: Run['state']) => run.history.some((h) => h.to === s);
  const final = reached('STOPPED_AT_PAY');
  const out: CheckResult[] = [];
  let failureShown = false;
  const step = (id: string, title: string, ok: boolean, message: string) => {
    if (ok) out.push({ id: `flow.${id}`, title, status: 'pass', message });
    else if (!failureShown) {
      failureShown = true;
      const why = run.failure
        ? `${run.failure.code}: ${run.failure.reason}`
        : `stuck in ${run.state}`;
      out.push({ id: `flow.${id}`, title, status: 'fail', message: why });
    } else out.push({ id: `flow.${id}`, title, status: 'skip', message: 'not reached' });
  };

  step('add', 'Add to cart', reached('IN_CART'), `size ${run.size ?? '?'} added`);
  step('cart', 'Cart → checkout', reached('CHECKOUT'), 'item found in the cart, checkout opened');
  if (reached('CHECKOUT') && !run.cart?.verified) {
    out.push({
      id: 'flow.cartVerified',
      title: 'Cart contents',
      status: 'warn',
      message: 'cart lines not fully readable: auto-place would stop at pay',
    });
  }
  for (const [task, title] of [
    ['address', 'Saved address'],
    ['delivery', 'Delivery method'],
    ['payment', 'Saved card'],
  ] as const) {
    const st = run.checkout[task];
    if (st) out.push({ id: `flow.${task}`, title, status: 'pass', message: st });
    else if (final) {
      out.push({
        id: `flow.${task}`,
        title,
        status: 'warn',
        message: 'never recognized on any checkout page; check by eye that the right one is used',
      });
    }
  }
  step('final', 'Final pay button', final, 'found and highlighted, NOT clicked');
  return out;
}

// ---- change detection -----------------------------------------------------------------------

export function compareFingerprints(
  base: SiteFingerprint,
  cur: SiteFingerprint,
): Omit<SiteChange, 'at'> | null {
  const moved = Object.entries(base.structure)
    .filter(([k, i]) => i >= 0 && (cur.structure[k] ?? -1) !== i)
    .map(([k]) => k);
  if (moved.length)
    return { kind: 'structure', details: `page structure changed: ${moved.join(', ')}` };
  if (base.buildId !== cur.buildId) return { kind: 'bundles', details: 'new site build' };
  const known = new Set(base.bundles);
  const added = cur.bundles.filter((b) => !known.has(b)).length;
  return added ? { kind: 'bundles', details: `${added} new script file(s)` } : null;
}

// ---- is a check needed? ---------------------------------------------------------------------

const HOUR = 3_600_000;
/** A failed check is retried automatically after this… */
export const FAILED_RETRY_MS = HOUR;
/** …or after this if the page just didn't load (network hiccup, not broken selectors). */
export const LOAD_RETRY_MS = 5 * 60_000;
/** Result id for "the reference page could not be opened". */
export const PAGE_LOAD_CHECK = 'page.load';

export interface CheckStateInput {
  /** Reference product URL, or null if not configured. */
  referenceUrl: string | null;
  manifestVersion: number;
  /** 0 = no periodic checks. */
  everyHours: number;
  now: number;
}

/** ok: arm · unchecked: no reference product configured, arm unchecked · due: run a quick check
 *  (first) · failed: don't arm. */
export type CheckState = 'ok' | 'unchecked' | 'due' | 'failed';

export function checkState(h: ShopHealth | undefined, i: CheckStateInput): CheckState {
  if (!i.referenceUrl) return 'unchecked';
  const q = h?.quick;
  if (!q || q.url !== i.referenceUrl || q.manifestVersion !== i.manifestVersion) return 'due';
  if (h.change?.kind === 'structure' && h.change.at > q.startedAt) return 'due';
  const age = i.now - q.startedAt;
  if (q.overall === 'fail') {
    const loadOnly = q.results.some((r) => r.id === PAGE_LOAD_CHECK && r.status === 'fail');
    const retry = loadOnly ? LOAD_RETRY_MS : FAILED_RETRY_MS;
    return i.everyHours > 0 && age > retry ? 'due' : 'failed';
  }
  return i.everyHours > 0 && age > i.everyHours * HOUR ? 'due' : 'ok';
}

/** Keeps the better verdict: checkout selectors are measured on several pages, and each only
 *  has to work on one of them. */
export function betterResult(a: CheckResult | undefined, b: CheckResult): CheckResult {
  const rank: Record<CheckStatus, number> = { pass: 0, warn: 1, skip: 2, fail: 3 };
  return a && rank[a.status] <= rank[b.status] ? a : b;
}

// ---- report ---------------------------------------------------------------------------------

const ICON: Record<CheckStatus, string> = { pass: '🟢', warn: '🟡', fail: '🔴', skip: '⚪' };

export const CHECK_LIMITS =
  'A pass means the selectors matched at that moment on the reference product. It cannot ' +
  'guarantee that other products behave the same, that you are still logged in later, or that ' +
  'a drop has no queue. The pay click itself, 3-D Secure and the confirmation are never tested.';

export function reportToMarkdown(r: HealthReport, change?: SiteChange): string {
  const lines = [
    `# QuickSnipe site check: ${r.shopId} (${r.level})`,
    '',
    `- Result: **${r.overall.toUpperCase()}**`,
    `- When: ${new Date(r.startedAt).toISOString()} (${(r.durationMs / 1000).toFixed(1)} s, ${r.trigger})`,
    `- Extension ${r.extensionVersion}, selectors v${r.manifestVersion} (${r.manifestStatus}, last verified ${r.lastVerified})`,
    `- Reference product: ${r.url.split('?')[0]}`,
    ...(change ? [`- Site change noticed: ${change.details}`] : []),
    '',
  ];
  for (const c of r.results) {
    lines.push(`${ICON[c.status]} **${c.id}** (${c.title}): ${c.message}`);
    if (c.status === 'pass' || c.status === 'skip') continue;
    if (c.selectorUsed) lines.push(`  - selector: \`${c.selectorUsed}\``);
    if (c.found) lines.push(`  - found: "${c.found}"`);
    if (c.snippet) lines.push('', '```html', c.snippet, '```', '');
  }
  lines.push('', `_${CHECK_LIMITS}_`);
  return lines.join('\n');
}
