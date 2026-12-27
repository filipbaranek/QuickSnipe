// Purchase-run state machine. Pure: transition(run, event, now) returns a new Run and never
// touches chrome.* APIs, so every edge is unit-testable. The background persists the result
// after every transition, which is what lets a run survive page navigations and worker restarts.
//
// The watch-item status (DISABLED / ARMING / WATCHING / …) is separate; a Run starts in
// IN_STOCK when a trigger fires (for "on page open" the stock is verified on the product page).

import type { TriggerKind } from './settings/schema';
import {
  isCheckoutPage,
  type CheckoutTask,
  type FailureCode,
  type PageKind,
  type Price,
} from './types';

export const RUN_STATES = [
  'IN_STOCK',
  'ON_PRODUCT',
  'SIZE_SELECTED',
  'IN_CART',
  'CHECKOUT',
  'READY_TO_PAY',
  'STOPPED_AT_PAY', // parked: final button highlighted, waiting for you
  'ORDER_SUBMITTED', // pay clicked, waiting for confirmation (3-D Secure happens here)
  'ORDER_PLACED',
  'FAILED',
  'ABORTED',
] as const;
export type RunState = (typeof RUN_STATES)[number];

export const TERMINAL_STATES: ReadonlySet<RunState> = new Set([
  'ORDER_PLACED',
  'FAILED',
  'ABORTED',
]);
export const isTerminal = (s: RunState): boolean => TERMINAL_STATES.has(s);

export type StopReason =
  | 'dryRun'
  | 'autoPlaceOff'
  | 'healthCheck'
  | 'priceUnverified'
  /** The cart holds something besides our item (or more of it than wanted). */
  | 'cartNotClean'
  /** The cart contents couldn't be read, so we can't be sure what the order contains. */
  | 'cartUnverified';
export type StepStatus = 'done' | 'skipped';

export type RunEvent =
  | { type: 'PAGE'; kind: PageKind }
  | { type: 'PRODUCT_OK'; price?: Price | undefined }
  | { type: 'SIZE_SELECTED'; size: string }
  | { type: 'ADDED_TO_CART' }
  | { type: 'CART_CHECKED'; verified: boolean; otherLines: number }
  | { type: 'QUANTITY_SET'; requested: number; actual: number }
  | { type: 'CHECKOUT_REQUESTED' }
  | { type: 'STEP_DONE'; step: CheckoutTask; status: StepStatus; detail?: string | undefined }
  | { type: 'CONTINUED' }
  | { type: 'PAY_READY' }
  | { type: 'STOPPED_AT_PAY'; reason: StopReason }
  | { type: 'ORDER_SUBMITTED' }
  | { type: 'FAIL'; code: FailureCode; reason: string }
  | { type: 'ABORT'; by: 'user' | 'system'; reason?: string | undefined };
export type RunEventType = RunEvent['type'];

export type RunPurpose = 'purchase' | 'healthCheck';
export type RunTrigger = TriggerKind | 'manual' | 'healthCheck';

/** Snapshot of the settings that decide what happens at the end. Frozen at run start, so
 *  flipping a toggle mid-checkout can't change the outcome of a run already in progress. */
export interface RunPolicy {
  dryRun: boolean;
  autoPlaceOrder: boolean;
  maxPrice?: number | undefined;
}

export interface TransitionRecord {
  /** Increasing per run; lets the background log each new entry exactly once. */
  seq: number;
  at: number;
  from: RunState;
  to: RunState;
  event: string;
}

export interface Run {
  id: string;
  itemId: string;
  shopId: string;
  purpose: RunPurpose;
  trigger: RunTrigger;
  policy: RunPolicy;
  tabId?: number | undefined;
  state: RunState;
  startedAt: number;
  updatedAt: number;
  deadlineAt: number;
  size?: string | undefined;
  quantity?: { requested: number; actual: number } | undefined;
  /** Result of the last cart check (see core/cart.ts). */
  cart?: { verified: boolean; otherLines: number } | undefined;
  price?: Price | undefined;
  checkout: Partial<Record<CheckoutTask, StepStatus>>;
  stopReason?: StopReason | undefined;
  failure?: { code: FailureCode; reason: string } | undefined;
  /** "STATE@page" → how many times a step was attempted there (loop protection). */
  attempts: Record<string, number>;
  history: TransitionRecord[];
}

export const HISTORY_CAP = 200;

export interface NewRunParams {
  id: string;
  itemId: string;
  shopId: string;
  purpose: RunPurpose;
  trigger: RunTrigger;
  policy: RunPolicy;
  now: number;
  timeoutMs: number;
  tabId?: number | undefined;
}

export function createRun(p: NewRunParams): Run {
  return {
    id: p.id,
    itemId: p.itemId,
    shopId: p.shopId,
    purpose: p.purpose,
    trigger: p.trigger,
    policy: { ...p.policy },
    tabId: p.tabId,
    state: 'IN_STOCK',
    startedAt: p.now,
    updatedAt: p.now,
    deadlineAt: p.now + p.timeoutMs,
    checkout: {},
    attempts: {},
    history: [
      { seq: 0, at: p.now, from: 'IN_STOCK', to: 'IN_STOCK', event: `START(${p.trigger})` },
    ],
  };
}

// ---- Transition table -----------------------------------------------------------------------
// state → event type → target state (or a function deciding it). Anything missing is invalid.
// FAIL and ABORT are accepted in every non-terminal state.

type EventOf<T extends RunEventType> = Extract<RunEvent, { type: T }>;
type Edge<T extends RunEventType> = RunState | ((ev: EventOf<T>, run: Run) => RunState);
type Edges = { [T in RunEventType]?: Edge<T> };

const stay = (_: unknown, run: Run): RunState => run.state;
const toProductOnProductPage = (ev: EventOf<'PAGE'>, run: Run): RunState =>
  ev.kind === 'product' && run.state === 'IN_STOCK' ? 'ON_PRODUCT' : run.state;
/** Order confirmation can appear after we clicked pay, or after you clicked it yourself. */
const confirmationOrStay = (ev: EventOf<'PAGE'>, run: Run): RunState =>
  ev.kind === 'order-confirmation' ? 'ORDER_PLACED' : run.state;

const TABLE: Record<RunState, Edges> = {
  IN_STOCK: { PAGE: toProductOnProductPage, PRODUCT_OK: 'ON_PRODUCT' },
  ON_PRODUCT: { PAGE: stay, PRODUCT_OK: stay, SIZE_SELECTED: 'SIZE_SELECTED' },
  SIZE_SELECTED: {
    PAGE: stay,
    PRODUCT_OK: stay,
    SIZE_SELECTED: stay,
    ADDED_TO_CART: 'IN_CART',
  },
  IN_CART: {
    PAGE: (ev, run) => (isCheckoutPage(ev.kind) ? 'CHECKOUT' : run.state),
    CART_CHECKED: stay,
    QUANTITY_SET: stay,
    CHECKOUT_REQUESTED: stay,
  },
  CHECKOUT: {
    PAGE: confirmationOrStay,
    CART_CHECKED: stay,
    QUANTITY_SET: stay,
    CHECKOUT_REQUESTED: stay,
    STEP_DONE: stay,
    CONTINUED: stay,
    PAY_READY: 'READY_TO_PAY',
  },
  READY_TO_PAY: {
    PAGE: confirmationOrStay,
    PAY_READY: stay,
    STOPPED_AT_PAY: 'STOPPED_AT_PAY',
    ORDER_SUBMITTED: 'ORDER_SUBMITTED',
  },
  STOPPED_AT_PAY: { PAGE: confirmationOrStay },
  ORDER_SUBMITTED: { PAGE: confirmationOrStay },
  ORDER_PLACED: {},
  FAILED: {},
  ABORTED: {},
};

export function allowedEvents(state: RunState): RunEventType[] {
  if (isTerminal(state)) return [];
  return [...(Object.keys(TABLE[state]) as RunEventType[]), 'FAIL', 'ABORT'];
}

export function describeEvent(ev: RunEvent): string {
  switch (ev.type) {
    case 'PAGE':
      return `PAGE(${ev.kind})`;
    case 'PRODUCT_OK':
      return ev.price ? `PRODUCT_OK(${ev.price.amount} ${ev.price.currency})` : 'PRODUCT_OK';
    case 'SIZE_SELECTED':
      return `SIZE_SELECTED(${ev.size})`;
    case 'CART_CHECKED':
      return `CART_CHECKED(${
        !ev.verified ? 'unverified' : ev.otherLines ? `${ev.otherLines} other line(s)` : 'ok'
      })`;
    case 'QUANTITY_SET':
      return `QUANTITY_SET(${ev.actual}/${ev.requested})`;
    case 'STEP_DONE':
      return `STEP_DONE(${ev.step}:${ev.status}${ev.detail ? ` – ${ev.detail}` : ''})`;
    case 'STOPPED_AT_PAY':
      return `STOPPED_AT_PAY(${ev.reason})`;
    case 'FAIL':
      return `FAIL(${ev.code}): ${ev.reason}`;
    case 'ABORT':
      return `ABORT(${ev.by}${ev.reason ? `: ${ev.reason}` : ''})`;
    default:
      return ev.type;
  }
}

export type TransitionResult =
  { ok: true; run: Run; changed: boolean } | { ok: false; error: string };

export function transition(run: Run, ev: RunEvent, now: number): TransitionResult {
  if (isTerminal(run.state)) {
    return { ok: false, error: `run is ${run.state}; ignoring ${describeEvent(ev)}` };
  }
  let to: RunState | undefined;
  if (ev.type === 'FAIL') to = 'FAILED';
  else if (ev.type === 'ABORT') to = 'ABORTED';
  else {
    const edge = TABLE[run.state][ev.type] as
      RunState | ((e: RunEvent, r: Run) => RunState) | undefined;
    to = typeof edge === 'function' ? edge(ev, run) : edge;
  }
  if (!to) return { ok: false, error: `invalid event ${describeEvent(ev)} in state ${run.state}` };

  const next: Run = { ...applyData(run, ev), state: to, updatedAt: now };
  const seq = (run.history.at(-1)?.seq ?? 0) + 1;
  next.history = [
    ...run.history,
    { seq, at: now, from: run.state, to, event: describeEvent(ev) },
  ].slice(-HISTORY_CAP);
  return { ok: true, run: next, changed: to !== run.state };
}

/** Copies event payloads into the run (selected size, price, …). */
function applyData(run: Run, ev: RunEvent): Run {
  switch (ev.type) {
    case 'PRODUCT_OK':
      return { ...run, price: ev.price ?? run.price };
    case 'SIZE_SELECTED':
      return { ...run, size: ev.size };
    case 'CART_CHECKED':
      return { ...run, cart: { verified: ev.verified, otherLines: ev.otherLines } };
    case 'QUANTITY_SET':
      return { ...run, quantity: { requested: ev.requested, actual: ev.actual } };
    case 'STEP_DONE':
      return { ...run, checkout: { ...run.checkout, [ev.step]: ev.status } };
    case 'STOPPED_AT_PAY':
      return { ...run, stopReason: ev.reason };
    case 'FAIL':
      return { ...run, failure: { code: ev.code, reason: ev.reason } };
    case 'ABORT':
      return { ...run, failure: { code: 'INTERNAL', reason: `aborted by ${ev.by}` } };
    default:
      return run;
  }
}

/** Applies several events in order; stops at the first invalid one. */
export function transitionAll(
  run: Run,
  events: readonly RunEvent[],
  now: number,
): { run: Run; errors: string[] } {
  let cur = run;
  const errors: string[] = [];
  for (const ev of events) {
    const r = transition(cur, ev, now);
    if (!r.ok) {
      errors.push(r.error);
      break;
    }
    cur = r.run;
  }
  return { run: cur, errors };
}
