// Pure polling math. The chrome.alarms wiring lives in the background; this is just numbers,
// so it can be unit-tested with a fake random generator.

export const POLL_MIN_SEC = 30; // chrome.alarms can't fire more often than every 30 s in MV3
export const BACKOFF_CAP_SEC = 15 * 60;

export type Rng = () => number; // returns [0, 1), like Math.random

/** Interval actually used: per-shop override if set, never below the minimum. */
export function effectiveIntervalSec(generalSec: number, shopOverrideSec?: number): number {
  return Math.max(POLL_MIN_SEC, shopOverrideSec ?? generalSec);
}

/** base × 2^failures, capped. 0 failures → base. */
export function backoffSec(baseSec: number, consecutiveFailures: number, capSec = BACKOFF_CAP_SEC) {
  const n = Math.max(0, Math.min(consecutiveFailures, 20));
  return Math.min(capSec, baseSec * 2 ** n);
}

/** Applies ±jitterPct % random jitter, never going below the minimum interval. */
export function withJitterMs(sec: number, jitterPct: number, rng: Rng = Math.random): number {
  const spread = (Math.min(Math.max(jitterPct, 0), 50) / 100) * sec;
  const jittered = sec + (rng() * 2 - 1) * spread;
  return Math.round(Math.max(POLL_MIN_SEC, jittered) * 1000);
}

export function nextDueAt(
  now: number,
  intervalSec: number,
  jitterPct: number,
  consecutiveFailures: number,
  rng: Rng = Math.random,
): number {
  return now + withJitterMs(backoffSec(intervalSec, consecutiveFailures), jitterPct, rng);
}

/** Earliest due time among items, for scheduling the single chrome alarm. */
export function earliestDue(dues: Iterable<number>): number | undefined {
  let min: number | undefined;
  for (const d of dues) if (min === undefined || d < min) min = d;
  return min;
}
