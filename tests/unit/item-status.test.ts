import { describe, expect, it } from 'vitest';
import { FIRST_CHECK_DELAY_MS, nextItemStatus, type StatusInput } from '../../src/core/item-status';
import type { ItemStatus, ItemStatusKind } from '../../src/core/items';
import { WatchItemSchema } from '../../src/core/settings/schema';

const NOW = 1_800_000_000_000;
const AT = NOW + 3_600_000;
const RESTOCK = { kind: 'restock' };
const DROP = { kind: 'timedDrop', at: AT };

const next = (
  status: ItemStatusKind,
  over: Partial<Omit<StatusInput, 'status' | 'item'>> & {
    triggers?: object[];
    enabled?: boolean;
    st?: Partial<ItemStatus>;
  } = {},
) => {
  const { triggers = [RESTOCK], enabled = true, st = {}, ...rest } = over;
  return nextItemStatus({
    item: WatchItemSchema.parse({
      id: 'i1',
      shopId: 'zara',
      url: 'https://www.zara.com/sk/sk/x-p01234567.html',
      product: { productId: '01234567' },
      label: 'X',
      sizes: ['M'],
      createdAt: 0,
      enabled,
      triggers,
    }),
    status: { status, updatedAt: 0, failures: 0, ...st },
    now: NOW,
    shopOn: true,
    running: false,
    dropOpen: false,
    gate: 'ok',
    ...rest,
  });
};

describe('nextItemStatus', () => {
  it('arms a new item and polls soon', () => {
    expect(next('DISABLED')).toMatchObject({
      status: 'WATCHING',
      nextDueAt: NOW + FIRST_CHECK_DELAY_MS,
    });
    expect(next('DISABLED', { triggers: [{ kind: 'onPageOpen' }] }).nextDueAt).toBeUndefined();
  });

  it('off switches: item, shop, stopped by you', () => {
    expect(next('WATCHING', { enabled: false }).status).toBe('DISABLED');
    expect(next('WATCHING', { shopOn: false }).status).toBe('DISABLED');
    expect(next('PAUSED').status).toBe('PAUSED');
    expect(next('PAUSED', { triggers: [DROP] }).status).toBe('PAUSED');
  });

  it('site check gate: due → check first, failed → not armed, passed → armed', () => {
    expect(next('DISABLED', { gate: 'due' }).status).toBe('ARMING');
    expect(next('ARM_FAILED', { gate: 'due' }).status).toBe('ARMING');
    expect(next('ARMING', { gate: 'failed' }).status).toBe('ARM_FAILED');
    expect(next('WATCHING', { gate: 'failed' }).status).toBe('ARM_FAILED');
    expect(next('SCHEDULED', { gate: 'failed', triggers: [DROP] }).status).toBe('ARM_FAILED');
    expect(next('ARMING').status).toBe('WATCHING');
    expect(next('ARM_FAILED').status).toBe('WATCHING');
    expect(next('DISABLED', { gate: 'unchecked' }).status).toBe('WATCHING');
  });

  it('a routine re-check does not disarm what is already armed', () => {
    const st = { nextDueAt: NOW + 7 };
    expect(next('WATCHING', { gate: 'due', st })).toMatchObject({ status: 'WATCHING', ...st });
    expect(next('SCHEDULED', { gate: 'due', triggers: [DROP] }).status).toBe('SCHEDULED');
  });

  it('a running purchase or an open drop is never disturbed by the gate', () => {
    expect(next('RUNNING', { running: true, gate: 'failed' }).status).toBe('RUNNING');
    expect(next('WATCHING', { dropOpen: true, gate: 'failed' }).status).toBe('WATCHING');
  });

  it('timed drop: scheduled, one-shot, then back to restock watching', () => {
    const both = { triggers: [RESTOCK, DROP] };
    expect(next('DISABLED', both)).toMatchObject({
      status: 'SCHEDULED',
      nextDueAt: AT - 120_000,
    });
    expect(next('SCHEDULED', { ...both, st: { dropDoneAt: AT } }).status).toBe('WATCHING');
    expect(next('SCHEDULED', { triggers: [DROP], st: { dropDoneAt: AT } }).status).toBe('DONE');
  });

  it('DONE and ERROR wait for you, unless a new drop is scheduled', () => {
    expect(next('DONE').status).toBe('DONE');
    expect(next('ERROR', { gate: 'failed' }).status).toBe('ERROR');
    expect(next('DONE', { triggers: [DROP] }).status).toBe('SCHEDULED');
  });
});
