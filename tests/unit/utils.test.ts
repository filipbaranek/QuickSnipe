import { describe, expect, it } from 'vitest';
import { Mutex } from '../../src/core/mutex';
import { parsePrice } from '../../src/core/price';
import {
  backoffSec,
  earliestDue,
  effectiveIntervalSec,
  nextDueAt,
  POLL_MIN_SEC,
  withJitterMs,
} from '../../src/core/scheduler';
import { looksLikeSize, normalizeSize, pickSize } from '../../src/core/sizes';

describe('sizes', () => {
  const opts = [
    { label: 'XS', available: false },
    { label: 'S', available: true },
    { label: 'EU 42', available: true },
  ];
  it('normalizes', () => expect(normalizeSize('  eu  42 ')).toBe('EU 42'));
  it('respects preference order and skips sold-out sizes', () => {
    expect(pickSize(['XS', 'S'], opts)).toEqual({ label: 'S', wanted: 'S', rank: 1 });
  });
  it('matches "42" to "EU 42" loosely', () => {
    expect(pickSize(['42'], opts)?.label).toBe('EU 42');
  });
  it('returns null when nothing matches', () => expect(pickSize(['XL'], opts)).toBeNull());
  it.each(['XS', 'M', 'XXL', '42', 'EU 42.5', '32/34', '75B', '3-4 YEARS', 'ONE SIZE', 's-m'])(
    'looksLikeSize(%s)',
    (s) => expect(looksLikeSize(s)).toBe(true),
  );
  it.each(['', 'Add to bag', 'Notify me', '€29.95', 'Size guide'])('!looksLikeSize(%s)', (s) =>
    expect(looksLikeSize(s)).toBe(false),
  );
});

describe('parsePrice', () => {
  it.each([
    ['1 299 Kč', 1299, 'CZK'],
    ['799 Kč', 799, 'CZK'],
    ['29,95 EUR', 29.95, 'EUR'],
    ['€1,299.00', 1299, 'EUR'],
    ['1.299,00 €', 1299, 'EUR'],
    ['1.299 Kč', 1299, 'CZK'],
    ['£ 45.99', 45.99, 'GBP'],
    ['159,90\u00a0zł', 159.9, 'PLN'],
    ['49.99', 49.99, ''],
  ])('%s → %d %s', (text, amount, currency) => {
    expect(parsePrice(text)).toEqual({ amount, currency });
  });
  it.each(['', 'Sold out', '0 Kč'])('rejects %j', (t) => expect(parsePrice(t)).toBeNull());
});

describe('scheduler', () => {
  it('enforces the minimum interval', () => {
    expect(effectiveIntervalSec(10)).toBe(POLL_MIN_SEC);
    expect(effectiveIntervalSec(60, 120)).toBe(120);
  });
  it('backs off exponentially with a cap', () => {
    expect([0, 1, 2, 3].map((n) => backoffSec(60, n))).toEqual([60, 120, 240, 480]);
    expect(backoffSec(60, 10)).toBe(900);
  });
  it('jitter stays within ±pct and never below minimum', () => {
    expect(withJitterMs(100, 20, () => 0)).toBe(80_000);
    expect(withJitterMs(100, 20, () => 0.999999)).toBeCloseTo(120_000, -2);
    expect(withJitterMs(30, 50, () => 0)).toBe(30_000);
  });
  it('nextDueAt combines both', () => {
    expect(nextDueAt(1000, 60, 0, 1, () => 0.5)).toBe(1000 + 120_000);
  });
  it('earliestDue', () => {
    expect(earliestDue([5, 3, 9])).toBe(3);
    expect(earliestDue([])).toBeUndefined();
  });
});

describe('Mutex', () => {
  it('serializes read-modify-write sections', async () => {
    const m = new Mutex();
    let value = 0;
    const incr = () =>
      m.run(async () => {
        const v = value;
        await new Promise((r) => setTimeout(r, 1));
        value = v + 1;
      });
    await Promise.all([incr(), incr(), incr(), incr()]);
    expect(value).toBe(4);
  });
  it('releases after an exception', async () => {
    const m = new Mutex();
    await expect(m.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(m.run(() => Promise.resolve(1))).resolves.toBe(1);
  });
});
