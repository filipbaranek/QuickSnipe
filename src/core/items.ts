// Watch-item status (separate from the per-run state machine) and the pure rules around it.

import type { Run } from './fsm';
import type { WatchItem } from './settings/schema';
import type { ProductRef, SizeOption } from './types';

export const ITEM_STATUSES = [
  'DISABLED', // not enabled, or no restock trigger
  'WATCHING', // restock polling active
  'RUNNING', // a purchase run is in progress
  'PAUSED', // you stopped it (popup "stop"); "start" re-arms
  'DONE', // run reached the pay step or placed the order; re-arm to watch again
  'ARM_FAILED', // site check failed, not armed (health checks, later step)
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
}

export const hasTrigger = (item: WatchItem, kind: WatchItem['triggers'][number]['kind']) =>
  item.triggers.some((t) => t.kind === kind);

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
