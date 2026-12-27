import { describe, expect, it } from 'vitest';
import { matchesItem, shouldWatch, statusAfterRun } from '../../src/core/items';
import type { Run } from '../../src/core/fsm';
import { WatchItemSchema } from '../../src/core/settings/schema';
import { makeRun } from '../helpers/runs';

const item = (over: Record<string, unknown> = {}) =>
  WatchItemSchema.parse({
    id: 'a',
    shopId: 'zara',
    url: 'https://www.zara.com/cz/en/x-p01234567.html?v1=1',
    product: { productId: '01234567', colorId: '1' },
    label: 'Shirt',
    sizes: ['M'],
    createdAt: 1,
    ...over,
  });
const ended = (state: Run['state'], over: Partial<Run> = {}): Run => ({
  ...makeRun(),
  state,
  ...over,
});

describe('watch items', () => {
  it('matchesItem: product id must match; colour only if the item has one', () => {
    expect(matchesItem({ productId: '01234567', colorId: '1' }, item())).toBe(true);
    expect(matchesItem({ productId: '01234567', colorId: '2' }, item())).toBe(false);
    expect(
      matchesItem(
        { productId: '01234567', colorId: '2' },
        item({ product: { productId: '01234567' } }),
      ),
    ).toBe(true);
    expect(matchesItem({ productId: '9' }, item())).toBe(false);
    expect(matchesItem(null, item())).toBe(false);
  });

  it('shouldWatch needs shop on, item on and a trigger', () => {
    expect(shouldWatch(item(), true)).toBe(true);
    expect(shouldWatch(item(), false)).toBe(false);
    expect(shouldWatch(item({ enabled: false }), true)).toBe(false);
    expect(shouldWatch(item({ triggers: [] }), true)).toBe(false);
  });

  it('after an order is placed the item is switched off (never buy twice)', () => {
    expect(statusAfterRun(ended('ORDER_PLACED'))).toMatchObject({
      status: 'DONE',
      disableItem: true,
    });
  });

  it('stopped at pay → DONE (not watching again by itself)', () => {
    expect(statusAfterRun(ended('STOPPED_AT_PAY', { stopReason: 'dryRun' }))).toMatchObject({
      status: 'DONE',
      disableItem: false,
    });
  });

  it('sold out again → keep watching; other failures → ERROR', () => {
    const f = (code: NonNullable<Run['failure']>['code']) =>
      statusAfterRun(ended('FAILED', { failure: { code, reason: 'x' } }))?.status;
    expect(f('NO_SIZE_AVAILABLE')).toBe('WATCHING');
    expect(f('NOT_LOGGED_IN')).toBe('ERROR');
    expect(f('ELEMENT_NOT_FOUND')).toBe('ERROR');
  });

  it('still running → null', () => {
    expect(statusAfterRun(ended('CHECKOUT'))).toBeNull();
  });
});
