// Pure rule for what a watch item should be doing right now, given its settings, the site check
// and any running purchase or drop. The watcher applies it to every item (background/watcher.ts).

import { dropOpenAt, dropPhase } from './drop';
import type { CheckState } from './health';
import { hasTrigger, pendingDrop, shouldWatch, type ItemStatus } from './items';
import type { WatchItem } from './settings/schema';

export const FIRST_CHECK_DELAY_MS = 5_000;

export interface StatusInput {
  item: WatchItem;
  status: ItemStatus;
  now: number;
  shopOn: boolean;
  /** A purchase run for this item is active. */
  running: boolean;
  /** The item's drop tab is open. */
  dropOpen: boolean;
  /** Site-check gate ("ok" if the gate is switched off). */
  gate: CheckState;
}

export function nextItemStatus(i: StatusInput): ItemStatus {
  const { item, status: s, now } = i;
  if (i.running) return { ...s, status: 'RUNNING' };
  if (!shouldWatch(item, i.shopOn)) {
    return {
      ...s,
      status: s.status === 'PAUSED' ? 'PAUSED' : 'DISABLED',
      nextDueAt: undefined,
    };
  }
  if (s.status === 'PAUSED') return s;
  // Drop tab open: the drop owns the item (no restock polling meanwhile).
  if (i.dropOpen) return { ...s, status: 'WATCHING', nextDueAt: undefined };

  const polls = hasTrigger(item, 'restock');
  const drop = pendingDrop(item, s, now);
  if (!drop) {
    if (!polls && !hasTrigger(item, 'onPageOpen')) {
      // Only a timed drop, and it's over (or was handled).
      return {
        ...s,
        status: 'DONE',
        nextDueAt: undefined,
        message: s.status === 'DONE' ? s.message : 'the drop is over',
      };
    }
    if (s.status === 'DONE' || s.status === 'ERROR') return s; // wait for an explicit re-arm
  }

  // From here on the item wants to be armed: the site check has a say.
  if (i.gate === 'failed') {
    return {
      ...s,
      status: 'ARM_FAILED',
      nextDueAt: undefined,
      message: 'not armed: the site check failed',
    };
  }
  // Items that are already armed stay armed while a routine re-check runs.
  const armed = s.status === 'WATCHING' || s.status === 'SCHEDULED' || s.status === 'RUNNING';
  if (i.gate === 'due' && !armed) {
    return { ...s, status: 'ARMING', nextDueAt: undefined, message: 'checking the site first' };
  }

  if (drop) {
    // A scheduled drop takes over the item until it's over.
    const opens = dropOpenAt(drop);
    return {
      ...s,
      status: 'SCHEDULED',
      nextDueAt: opens,
      message:
        dropPhase(drop, now) === 'open'
          ? 'drop window running: opening the page'
          : `drop ${new Date(drop.at).toLocaleString()} (page opens ${new Date(opens).toLocaleTimeString()})`,
    };
  }
  if (s.status === 'WATCHING') {
    return { ...s, nextDueAt: polls ? (s.nextDueAt ?? now + FIRST_CHECK_DELAY_MS) : undefined };
  }
  return {
    ...s,
    status: 'WATCHING',
    failures: 0,
    nextDueAt: polls ? now + FIRST_CHECK_DELAY_MS : undefined,
    message: polls ? undefined : 'waiting for you to open the product page',
  };
}
