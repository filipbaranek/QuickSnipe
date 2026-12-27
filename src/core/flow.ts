// Flow engine: given a run and the page its tab is on, decides what to do next.
// Pure decision logic. The background executes the decision (navigate the tab, or send a
// StepCommand to the content script) and feeds the resulting events back into the FSM.

import { isTerminal, type Run, type StopReason } from './fsm';
import type { StepCommand } from './steps';
import {
  isCheckoutPage,
  type DeliveryPref,
  type FailureCode,
  type PageKind,
  type ProductRef,
} from './types';

export const MAX_ATTEMPTS = 3;
/** Attempt key for clicking the final button. Recorded (and persisted) BEFORE the click, so
 *  the button is clicked at most once per run, even if the reply is lost or the worker dies. */
export const PLACE_ORDER_KEY = 'placeOrder';

export interface FlowContext {
  page: PageKind;
  productUrl: string;
  /** The watched product variant, used to find our line in the cart. */
  product?: ProductRef | undefined;
  cartUrl: string;
  sizes: readonly string[];
  quantity: number;
  checkout: {
    delivery: DeliveryPref;
    addressHint?: string | undefined;
    cardLast4?: string | undefined;
    useCvv: boolean;
  };
}

export type Decision =
  | { action: 'execute'; command: StepCommand; attemptKey: string }
  | { action: 'navigate'; url: string; attemptKey: string }
  | { action: 'wait'; why: string }
  | { action: 'fail'; code: FailureCode; reason: string }
  | { action: 'done' };

/**
 * Why the run must stop at the pay button, or null if it may click it.
 * This is the single guard for placing an order; drivers never decide it.
 */
export function stopReason(run: Run): StopReason | null {
  if (run.purpose === 'healthCheck') return 'healthCheck';
  if (run.policy.dryRun) return 'dryRun';
  if (!run.policy.autoPlaceOrder) return 'autoPlaceOff';
  const max = run.policy.maxPrice;
  if (max !== undefined && (!run.price || run.price.amount > max)) return 'priceUnverified';
  // Auto-placing is only safe if we know the order is exactly our item.
  if (!run.cart?.verified) return 'cartUnverified';
  if (run.cart.otherLines > 0) return 'cartNotClean';
  if (run.quantity && run.quantity.actual > run.quantity.requested) return 'cartNotClean';
  return null;
}

export function decideNext(run: Run, ctx: FlowContext, now: number): Decision {
  if (isTerminal(run.state)) return { action: 'done' };
  if (now > run.deadlineAt) return { action: 'fail', code: 'TIMEOUT', reason: 'run timed out' };
  if (ctx.page === 'login') {
    return { action: 'fail', code: 'NOT_LOGGED_IN', reason: 'shop asked to log in' };
  }

  const d = rawDecision(run, ctx);
  if (d.action === 'execute' || d.action === 'navigate') {
    const n = run.attempts[d.attemptKey] ?? 0;
    if (n >= MAX_ATTEMPTS) {
      return {
        action: 'fail',
        code: 'STUCK',
        reason: `no progress after ${n} attempts in ${d.attemptKey}`,
      };
    }
  }
  return d;
}

/** Returns a copy of the run with the attempt counter for `key` incremented. */
export function withAttempt(run: Run, key: string): Run {
  return { ...run, attempts: { ...run.attempts, [key]: (run.attempts[key] ?? 0) + 1 } };
}

function rawDecision(run: Run, ctx: FlowContext): Decision {
  const attemptKey = `${run.state}@${ctx.page}`;
  const exec = (command: StepCommand): Decision => ({ action: 'execute', command, attemptKey });
  const nav = (url: string): Decision => ({ action: 'navigate', url, attemptKey });
  const onCheckout = isCheckoutPage(ctx.page);

  switch (run.state) {
    case 'IN_STOCK':
    case 'ON_PRODUCT':
    case 'SIZE_SELECTED':
      return ctx.page === 'product'
        ? exec({ type: 'product', sizes: [...ctx.sizes], maxPrice: run.policy.maxPrice })
        : nav(ctx.productUrl);

    case 'IN_CART':
      if (ctx.page === 'cart') return exec(cartCommand(run, ctx));
      if (ctx.page === 'product') return nav(ctx.cartUrl);
      return { action: 'wait', why: 'waiting for the cart page' };

    case 'CHECKOUT':
      if (onCheckout) {
        return exec({
          type: 'checkout',
          done: { ...run.checkout },
          delivery: ctx.checkout.delivery,
          addressHint: ctx.checkout.addressHint,
          cardLast4: ctx.checkout.cardLast4,
          useCvv: ctx.checkout.useCvv,
          final: ctx.page === 'checkout-review',
        });
      }
      // Bounced back to the cart (e.g. stock changed): retry "go to checkout" a few times.
      if (ctx.page === 'cart') return exec(cartCommand(run, ctx));
      return { action: 'wait', why: `unexpected page "${ctx.page}" during checkout` };

    case 'READY_TO_PAY': {
      if (!onCheckout) return { action: 'wait', why: 'waiting for the checkout page' };
      const reason = stopReason(run);
      if (reason) return exec({ type: 'stopAtPay', reason });
      if ((run.attempts[PLACE_ORDER_KEY] ?? 0) > 0) {
        return { action: 'wait', why: 'pay button already clicked once; waiting for confirmation' };
      }
      return { action: 'execute', command: { type: 'placeOrder' }, attemptKey: PLACE_ORDER_KEY };
    }

    case 'STOPPED_AT_PAY':
      return { action: 'wait', why: 'stopped at the pay button; waiting for you' };
    case 'ORDER_SUBMITTED':
      return { action: 'wait', why: 'waiting for order confirmation (3-D Secure?)' };
    default:
      return { action: 'done' };
  }
}

function cartCommand(run: Run, ctx: FlowContext): StepCommand {
  return {
    type: 'cart',
    ref: ctx.product,
    size: run.size ?? ctx.sizes[0] ?? '',
    quantity: ctx.quantity,
  };
}
