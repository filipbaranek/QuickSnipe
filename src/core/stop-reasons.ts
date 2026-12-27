// User-facing texts for why a run stopped at the final button. Shared by the on-page banner
// (content script) and the desktop notification (background).

import type { StopReason } from './fsm';

export interface StopText {
  /** Notification title prefix, e.g. "Ready to pay". */
  title: string;
  /** One sentence: what happened and what to do. */
  message: string;
}

export const STOP_TEXTS: Record<StopReason, StopText> = {
  dryRun: {
    title: 'Dry run reached payment',
    message: 'Stopped before payment. Nothing was ordered; the item is in your cart.',
  },
  autoPlaceOff: {
    title: 'Ready to pay',
    message: 'Review the order, then click the highlighted button.',
  },
  healthCheck: {
    title: 'Site check reached payment',
    message: 'Reached the final button (not clicked).',
  },
  priceUnverified: {
    title: 'Ready to pay: price not verified',
    message: 'The price could not be checked against your max price. Review before paying.',
  },
  cartNotClean: {
    title: 'Ready to pay: check your cart',
    message:
      'The cart contains other items (or more pieces than wanted), so the order was not placed automatically. Review before paying.',
  },
  cartUnverified: {
    title: 'Ready to pay: cart not verified',
    message:
      'The cart contents could not be read, so the order was not placed automatically. Review before paying.',
  },
};
