import { describe, expect, it } from 'vitest';
import {
  decideDrop,
  dropEndsAt,
  dropOpenAt,
  dropPhase,
  dropReloadDelayMs,
  type DropConfig,
} from '../../src/core/drop';
import { pendingDrop } from '../../src/core/items';
import { WatchItemSchema } from '../../src/core/settings/schema';

const AT = Date.UTC(2026, 11, 31, 14, 0, 0); // 15:00 in Bratislava
const cfg: DropConfig = { at: AT, leadSec: 120, refreshSec: 5, windowMin: 10 };
const session = { at: AT, endsAt: dropEndsAt(cfg), refreshSec: 5 };
const mid = () => 0.5; // no jitter

const item = (over: Record<string, unknown> = {}) =>
  WatchItemSchema.parse({
    id: 'i1',
    shopId: 'zara',
    url: 'https://www.zara.com/sk/sk/x-p01234567.html',
    product: { productId: '01234567' },
    label: 'X',
    sizes: ['M'],
    createdAt: 0,
    triggers: [{ kind: 'timedDrop', at: AT }],
    ...over,
  });

describe('timed drop', () => {
  it('phases: upcoming → open (lead + window) → over', () => {
    expect(dropOpenAt(cfg)).toBe(AT - 120_000);
    expect(dropPhase(cfg, AT - 120_001)).toBe('upcoming');
    expect(dropPhase(cfg, AT - 60_000)).toBe('open');
    expect(dropPhase(cfg, AT + 9 * 60_000)).toBe('open');
    expect(dropPhase(cfg, AT + 10 * 60_000)).toBe('over');
  });

  it('before the drop: reload exactly at the drop time', () => {
    expect(decideDrop(session, AT - 90_000, false, 20, mid)).toEqual({ action: 'reload', at: AT });
  });

  it('during the window: reload every refreshSec ± jitter', () => {
    expect(decideDrop(session, AT + 1000, false, 20, mid)).toEqual({
      action: 'reload',
      at: AT + 6000,
    });
    expect(dropReloadDelayMs(5, 20, () => 0)).toBe(4000);
    expect(dropReloadDelayMs(5, 20, () => 1)).toBe(6000);
    expect(dropReloadDelayMs(3, 50, () => 0)).toBe(2500); // floor
  });

  it('available → buy, even slightly before the announced time', () => {
    expect(decideDrop(session, AT - 5000, true, 20)).toEqual({ action: 'buy' });
    expect(decideDrop(session, AT + 60_000, true, 20)).toEqual({ action: 'buy' });
  });

  it('ends when the window is over (or the next reload would be after it)', () => {
    const end = { action: 'end', reason: 'the drop window ended' };
    expect(decideDrop(session, dropEndsAt(cfg), false, 20)).toEqual(end);
    expect(decideDrop(session, dropEndsAt(cfg) - 2000, false, 20, mid)).toEqual(end);
  });

  it('settings: defaults and limits', () => {
    const t = item().triggers[0];
    expect(t).toEqual({ kind: 'timedDrop', at: AT, leadSec: 120, refreshSec: 5, windowMin: 10 });
    const drop = (over: object) => ({ triggers: [{ kind: 'timedDrop', at: AT, ...over }] });
    expect(() => item(drop({ refreshSec: 1 }))).toThrow(); // ≥ 3 s
    expect(() => item(drop({ windowMin: 60 }))).toThrow(); // ≤ 30 min
    expect(() => item(drop({ leadSec: 10 }))).toThrow(); // ≥ 30 s
  });

  it('pendingDrop: one-shot per drop time; a new time is a new drop', () => {
    const now = AT - 60_000;
    expect(pendingDrop(item(), undefined, now)?.at).toBe(AT);
    expect(pendingDrop(item(), { dropDoneAt: AT }, now)).toBeUndefined();
    expect(pendingDrop(item(), { dropDoneAt: AT - 1 }, now)?.at).toBe(AT);
    expect(pendingDrop(item(), undefined, AT + 11 * 60_000)).toBeUndefined();
    expect(pendingDrop(item({ triggers: [{ kind: 'restock' }] }), undefined, now)).toBeUndefined();
  });
});
