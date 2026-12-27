// Pure "what to show" helpers for the popup and options page.

import type { CheckState, HealthReport, ShopHealth } from '../../core/health';
import type { ItemStatus, ItemStatusKind } from '../../core/items';
import type { GeneralSettings, WatchItem } from '../../core/settings/schema';

export type Tone = 'ok' | 'warn' | 'bad' | 'busy' | 'idle';
export interface Badge {
  label: string;
  tone: Tone;
}

const STATUS: Record<ItemStatusKind, Badge> = {
  DISABLED: { label: 'Off', tone: 'idle' },
  WATCHING: { label: 'Watching', tone: 'ok' },
  SCHEDULED: { label: 'Drop scheduled', tone: 'ok' },
  ARMING: { label: 'Checking site', tone: 'busy' },
  RUNNING: { label: 'Buying', tone: 'busy' },
  PAUSED: { label: 'Stopped', tone: 'idle' },
  DONE: { label: 'Done', tone: 'idle' },
  ARM_FAILED: { label: 'Not armed', tone: 'bad' },
  ERROR: { label: 'Needs attention', tone: 'bad' },
};
export const statusBadge = (s: ItemStatus | undefined): Badge => STATUS[s?.status ?? 'DISABLED'];

/** Items doing something can be stopped, all others started. */
export const canStop = (s: ItemStatus | undefined): boolean =>
  !!s && ['WATCHING', 'SCHEDULED', 'ARMING', 'RUNNING'].includes(s.status);

export function modeBadge(g: Pick<GeneralSettings, 'dryRun' | 'autoPlaceOrder'>): Badge {
  if (g.dryRun) return { label: 'Dry run: never orders', tone: 'ok' };
  return g.autoPlaceOrder
    ? { label: 'Live: places orders automatically', tone: 'bad' }
    : { label: 'Live: stops before paying', tone: 'warn' };
}

export function healthBadge(
  h: ShopHealth | undefined,
  state: CheckState,
  running: boolean,
  now: number,
): Badge {
  if (running) return { label: 'checking…', tone: 'busy' };
  if (state === 'unchecked') return { label: 'no reference product set', tone: 'warn' };
  const q = h?.quick;
  if (!q) return { label: 'not checked yet', tone: 'idle' };
  if (h.change?.kind === 'structure') return { label: 'site updated: re-run check', tone: 'warn' };
  return {
    label: `${OVERALL[q.overall].label} ${ago(q.startedAt, now)}`,
    tone: OVERALL[q.overall].tone,
  };
}
const OVERALL: Record<HealthReport['overall'], Badge> = {
  pass: { label: 'passed', tone: 'ok' },
  warn: { label: 'passed with warnings', tone: 'warn' },
  fail: { label: 'failed', tone: 'bad' },
};
export const overallBadge = (o: HealthReport['overall']): Badge => OVERALL[o];

function span(ms: number): string {
  const s = Math.round(Math.abs(ms) / 1000);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s < 600 && s % 60 ? ` ${s % 60} s` : ''}`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86_400)} days`;
}
export const ago = (t: number, now: number): string =>
  now - t < 5000 ? 'just now' : `${span(now - t)} ago`;
export const until = (t: number, now: number): string => (t <= now ? 'now' : `in ${span(t - now)}`);

export function triggerText(item: WatchItem): string {
  return item.triggers
    .map((t) =>
      t.kind === 'restock'
        ? 'restock'
        : t.kind === 'onPageOpen'
          ? 'on page open'
          : `drop ${new Date(t.at).toLocaleString()}`,
    )
    .join(' · ');
}

/** Epoch ms ↔ value of <input type="datetime-local" step="1">, in local time. */
export function toLocalInput(t: number): string {
  const d = new Date(t);
  return new Date(t - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}
export function fromLocalInput(v: string): number | null {
  const t = new Date(v).getTime();
  return v && Number.isFinite(t) ? t : null;
}

/** "M, L / S" → ['M', 'L', 'S'] (order = preference, duplicates removed). */
export function parseSizes(text: string): string[] {
  const seen = new Set<string>();
  return text
    .split(/[,;/>\n]+/)
    .map((s) => s.trim())
    .filter((s) => s && !seen.has(s.toUpperCase()) && seen.add(s.toUpperCase()));
}
