// Watch-item status (separate from the per-run state machine) and the pure rules around it.

import type { Run } from './fsm';
import { dropPhase } from './drop';
import type { TimedDropTrigger, WatchItem } from './settings/schema';
import type { ProductRef, SizeOption } from './types';

export const ITEM_STATUSES = [
  'DISABLED', // not enabled, or no restock trigger
  'WATCHING', // armed: restock polling, waiting for the page to open, or a drop in progress
  'SCHEDULED', // a timed drop is coming up (the tab opens shortly before)
  'ARMING', // a site check runs first
  'RUNNING', // a purchase run is in progress
  'PAUSED', // you stopped it (popup "stop"); "start" re-arms
  'DONE', // run reached the pay step or placed the order; re-arm to watch again
  'ARM_FAILED', // site check failed, not armed until one passes
  'ERROR', // needs your attention (e.g. logged out, selectors broken)
] as const;
export type ItemStatusKind = (typeof ITEM_STATUSES)[number];

export interface ItemStatus {
  status: ItemStatusKind;
  updatedAt: number;
  nextDueAt?: number | undefined;
  /** Consecutive failed stock checks (drives back-off). */
  failures: number;
  lastCheckAt?: number | undefined;
  lastSizes?: SizeOption[] | undefined;
  lastSource?: 'api' | 'dom' | undefined;
  message?: string | undefined;
  lastRunId?: string | undefined;
  /** `at` of the last timed drop that was handled (one-shot: it isn't scheduled again). */
  dropDoneAt?: number | undefined;
}

export const hasTrigger = (item: WatchItem, kind: WatchItem['triggers'][number]['kind']) =>
  item.triggers.some((t) => t.kind === kind);

/** The item's timed-drop trigger, if it has one. */
export const dropTrigger = (item: WatchItem): TimedDropTrigger | undefined =>
  item.triggers.find((t): t is TimedDropTrigger => t.kind === 'timedDrop');

/** A drop that is still to come or in progress (not handled yet, window not over). */
export function pendingDrop(
  item: WatchItem,
  status: Pick<ItemStatus, 'dropDoneAt'> | undefined,
  now: number,
): TimedDropTrigger | undefined {
  const d = dropTrigger(item);
  if (!d || status?.dropDoneAt === d.at || dropPhase(d, now) === 'over') return undefined;
  return d;
}

/** Armed = enabled with at least one trigger. Polling only happens for the restock trigger. */
export function shouldWatch(item: WatchItem, shopEnabled: boolean): boolean {
  return shopEnabled && item.enabled && item.triggers.length > 0;
}

/** Does a product page (parsed ref) belong to this watch item? Colour must match if the item
 *  has one; an item without colour matches any colour of the product. */
export function matchesItem(ref: ProductRef | null, item: WatchItem): boolean {
  if (!ref || ref.productId !== item.product.productId) return false;
  return item.product.colorId === undefined || item.product.colorId === ref.colorId;
}

export interface AfterRun {
  status: ItemStatusKind;
  /** Turn the item off in settings (an order was placed: never buy twice). */
  disableItem: boolean;
  message: string;
}

/** Item status once a run ends (or parks at the pay button). */
export function statusAfterRun(run: Run): AfterRun | null {
  switch (run.state) {
    case 'ORDER_PLACED':
      return { status: 'DONE', disableItem: true, message: 'Order placed' };
    case 'STOPPED_AT_PAY':
      return { status: 'DONE', disableItem: false, message: `Stopped at pay (${run.stopReason})` };
    case 'ABORTED':
      return { status: 'DONE', disableItem: false, message: run.failure?.reason ?? 'Aborted' };
    case 'FAILED': {
      const code = run.failure?.code;
      // Transient: sold out again / price changed → keep watching.
      if (code === 'NO_SIZE_AVAILABLE' || code === 'PRICE_TOO_HIGH') {
        return { status: 'WATCHING', disableItem: false, message: run.failure?.reason ?? '' };
      }
      return {
        status: 'ERROR',
        disableItem: false,
        message: `${code ?? 'FAILED'}: ${run.failure?.reason ?? ''}`,
      };
    }
    default:
      return null; // still running
  }
}
