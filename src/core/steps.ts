// Step executor: runs inside the content script. Takes one StepCommand from the background,
// drives the page through the shop's PageDriver and returns the resulting FSM events.
// Shop-agnostic: it only knows the PageDriver interface.

import { checkCart } from './cart';
import { DriverError } from './errors';
import type { RunEvent, StepStatus, StopReason } from './fsm';
import type { Logger } from './log';
import type { PageDriver } from './adapter';
import { pickSize } from './sizes';
import type { CheckoutTask, DeliveryPref, FailureCode, ProductRef, StepOutcome } from './types';

export type StepCommand =
  | { type: 'product'; sizes: string[]; maxPrice?: number | undefined }
  | { type: 'cart'; ref?: ProductRef | undefined; size: string; quantity: number }
  | {
      type: 'checkout';
      done: Partial<Record<CheckoutTask, StepStatus>>;
      delivery: DeliveryPref;
      addressHint?: string | undefined;
      cardLast4?: string | undefined;
      useCvv: boolean;
      /** The order-summary page: only the final button may be clicked here, nothing else. */
      final?: boolean | undefined;
    }
  | { type: 'stopAtPay'; reason: StopReason }
  | { type: 'placeOrder' };

export interface StepDeps {
  /** Asks the background for the CVV; null if the vault is locked or disabled. */
  getCvv(): Promise<string | null>;
  /** Visually highlights the final button (outline + scroll into view). */
  highlight(el: Element): void;
  log?: Logger | undefined;
}

export interface StepResult {
  events: RunEvent[];
  /** True if the step triggered a navigation; the background waits for the next page report
   *  instead of deciding again on the current page. */
  expectNavigation: boolean;
}

/** Pay-button lookup on intermediate checkout pages (after the page has settled). */
export const PAY_PROBE_TIMEOUT_MS = 600;
export const PAY_LOCATE_TIMEOUT_MS = 5000;

class StepFailure extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
  }
}
const fail = (code: FailureCode, reason: string): never => {
  throw new StepFailure(code, reason);
};

export async function executeStep(
  driver: PageDriver,
  cmd: StepCommand,
  deps: StepDeps,
): Promise<StepResult> {
  const events: RunEvent[] = [];
  try {
    const expectNavigation = await run(driver, cmd, deps, events);
    return { events, expectNavigation };
  } catch (e) {
    events.push(toFailEvent(e));
    deps.log?.warn(`step ${cmd.type} failed`, events[events.length - 1]);
    return { events, expectNavigation: false };
  }
}

function toFailEvent(e: unknown): RunEvent {
  if (e instanceof StepFailure || e instanceof DriverError) {
    return { type: 'FAIL', code: e.code, reason: e.message };
  }
  return { type: 'FAIL', code: 'INTERNAL', reason: e instanceof Error ? e.message : String(e) };
}

async function run(
  driver: PageDriver,
  cmd: StepCommand,
  deps: StepDeps,
  events: RunEvent[],
): Promise<boolean> {
  switch (cmd.type) {
    case 'product': {
      const info = await driver.getProductInfo();
      if (cmd.maxPrice !== undefined) {
        if (!info.price) fail('PRICE_UNKNOWN', 'max price is set but the price could not be read');
        else if (info.price.amount > cmd.maxPrice) {
          fail('PRICE_TOO_HIGH', `price ${info.price.amount} > max ${cmd.maxPrice}`);
        }
      }
      events.push({ type: 'PRODUCT_OK', price: info.price });

      const sizes = await driver.getSizes();
      const pick = pickSize(cmd.sizes, sizes);
      if (!pick) {
        const avail = sizes.filter((s) => s.available).map((s) => s.label);
        fail(
          'NO_SIZE_AVAILABLE',
          `wanted [${cmd.sizes.join(', ')}], available [${avail.join(', ') || 'none'}]`,
        );
        return false;
      }
      await driver.selectSize(pick.label);
      events.push({ type: 'SIZE_SELECTED', size: pick.label });
      await driver.addToCart();
      events.push({ type: 'ADDED_TO_CART' });
      return false;
    }

    case 'cart': {
      const target = { ref: cmd.ref, size: cmd.size };
      const check = checkCart(await driver.readCart(), target);
      if (check.verified && !check.target) {
        fail('STEP_FAILED', `our item (size ${cmd.size}) is not in the cart`);
      }
      events.push({ type: 'CART_CHECKED', verified: check.verified, otherLines: check.otherLines });

      // Unknown line (unverified cart) → assume the 1 piece we just added.
      const current = check.target?.quantity ?? 1;
      if (current !== cmd.quantity) {
        const actual = driver.setQuantity
          ? await driver.setQuantity(target, cmd.quantity)
          : current;
        events.push({ type: 'QUANTITY_SET', requested: cmd.quantity, actual });
      }
      await driver.goToCheckout();
      events.push({ type: 'CHECKOUT_REQUESTED' });
      return true;
    }

    case 'checkout': {
      const getCvv = cmd.useCvv ? () => deps.getCvv() : () => Promise.resolve(null);
      const tasks: [CheckoutTask, () => Promise<StepOutcome>][] = [
        ['address', () => driver.confirmAddress(cmd.addressHint)],
        ['delivery', () => driver.selectDelivery(cmd.delivery)],
        ['payment', () => driver.selectSavedCard(cmd.cardLast4)],
        ['cvv', () => driver.fillCvvIfRequested(getCvv)],
      ];
      for (const [task, fn] of tasks) {
        if (cmd.done[task]) continue;
        const out = await fn();
        if (out.status === 'failed') fail('STEP_FAILED', `${task}: ${out.reason}`);
        else if (out.status !== 'notApplicable') {
          events.push({ type: 'STEP_DONE', step: task, status: out.status, detail: out.detail });
        }
      }
      const timeoutMs = cmd.final ? PAY_LOCATE_TIMEOUT_MS : PAY_PROBE_TIMEOUT_MS;
      if (await driver.locatePlaceOrder({ timeoutMs })) {
        events.push({ type: 'PAY_READY' });
        return false;
      }
      if (cmd.final) {
        // Never "continue" from the summary page: the only button that moves on is pay.
        fail(
          'ELEMENT_NOT_FOUND',
          'order summary page, but the final pay button was not recognized (or is disabled); not clicking anything else here',
        );
      }
      await driver.continueCheckout();
      events.push({ type: 'CONTINUED' });
      return true;
    }

    case 'stopAtPay': {
      const el = await driver.locatePlaceOrder({ timeoutMs: PAY_LOCATE_TIMEOUT_MS });
      if (!el) fail('ELEMENT_NOT_FOUND', 'final pay button not found');
      else deps.highlight(el);
      events.push({ type: 'STOPPED_AT_PAY', reason: cmd.reason });
      return false;
    }

    case 'placeOrder':
      await driver.placeOrder();
      events.push({ type: 'ORDER_SUBMITTED' });
      return true;
  }
}
