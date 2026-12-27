// Timed drop: a product released at a known time (e.g. 15:00). The restock watcher polls at
// most every 30 s (default 60 s), which is too slow for that. A drop instead:
//
//   at − leadSec   open the product page in a foreground tab (you see it; it's logged in)
//   at             reload exactly then (timer in the page), and every refreshSec ± jitter
//                  afterwards, until a wanted size is available → run the purchase in that tab
//   at + windowMin give up; the trigger is spent (one-shot)
//
// That is what a person refreshing at a drop does, bounded in time. If the shop shows a queue
// or waiting room, the tab waits in it like you would: nothing here bypasses anything.
// Pure logic; the background (background/drops.ts) executes the decisions.

export const DROP_REFRESH_MIN_SEC = 3;
/** Jitter never takes a reload interval below this. */
const DROP_RELOAD_FLOOR_MS = 2500;
export const DROP_LEAD_MIN_SEC = 30;
export const DROP_WINDOW_MAX_MIN = 30;

export interface DropConfig {
  /** Drop time (epoch ms, your computer's clock). */
  at: number;
  leadSec: number;
  refreshSec: number;
  windowMin: number;
}

export const dropOpenAt = (c: DropConfig): number => c.at - c.leadSec * 1000;
export const dropEndsAt = (c: DropConfig): number => c.at + c.windowMin * 60_000;

export type DropPhase = 'upcoming' | 'open' | 'over';

/** upcoming: before the tab opens · open: tab open (lead time or refresh window) · over. */
export function dropPhase(c: DropConfig, now: number): DropPhase {
  if (now >= dropEndsAt(c)) return 'over';
  return now >= dropOpenAt(c) ? 'open' : 'upcoming';
}

/** One drop in progress (persisted in session storage). */
export interface DropSession {
  itemId: string;
  tabId: number;
  /** The trigger's `at`; identifies which drop this is (a new `at` = a new drop). */
  at: number;
  endsAt: number;
  refreshSec: number;
  openedAt: number;
  reloads: number;
  lastReportAt?: number | undefined;
  nextReloadAt?: number | undefined;
  /** Set once we told you that a run elsewhere blocks buying (so we don't repeat it). */
  blockedNotified?: boolean | undefined;
  /** A purchase run was started in the tab; it owns the tab until it ends. */
  buying?: boolean | undefined;
}

export type DropDecision =
  { action: 'buy' } | { action: 'reload'; at: number } | { action: 'end'; reason: string };

/**
 * After the drop tab reported a page: buy now, reload when, or give up.
 * `available`: a wanted size is in stock on this page (false if it isn't a product page yet).
 * Available before the drop time counts too: buy as early as the shop allows.
 */
export function decideDrop(
  s: Pick<DropSession, 'at' | 'endsAt' | 'refreshSec'>,
  now: number,
  available: boolean,
  jitterPct: number,
  rand: () => number = Math.random,
): DropDecision {
  if (available) return { action: 'buy' };
  if (now >= s.endsAt) return { action: 'end', reason: 'the drop window ended' };
  if (now < s.at) return { action: 'reload', at: s.at }; // first reload exactly at drop time
  const next = now + dropReloadDelayMs(s.refreshSec, jitterPct, rand);
  if (next >= s.endsAt) return { action: 'end', reason: 'the drop window ended' };
  return { action: 'reload', at: next };
}

/** refreshSec ± jitterPct (capped at ±50 %), never below 2.5 s. */
export function dropReloadDelayMs(
  refreshSec: number,
  jitterPct: number,
  rand: () => number = Math.random,
): number {
  const spread = Math.min(Math.max(jitterPct, 0), 50) / 100;
  const ms = refreshSec * 1000 * (1 + (rand() * 2 - 1) * spread);
  return Math.round(Math.max(DROP_RELOAD_FLOOR_MS, ms));
}
