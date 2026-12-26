import { describe, expect, it } from 'vitest';
import {
  allowedEvents,
  HISTORY_CAP,
  RUN_STATES,
  transition,
  transitionAll,
  type RunEvent,
} from '../../src/core/fsm';
import { makeRun, T0 } from '../helpers/runs';

const HAPPY: RunEvent[] = [
  { type: 'PAGE', kind: 'product' },
  { type: 'PRODUCT_OK', price: { amount: 799, currency: 'CZK' } },
  { type: 'SIZE_SELECTED', size: 'M' },
  { type: 'ADDED_TO_CART' },
  { type: 'PAGE', kind: 'cart' },
  { type: 'CHECKOUT_REQUESTED' },
  { type: 'PAGE', kind: 'checkout-address' },
  { type: 'STEP_DONE', step: 'address', status: 'done' },
  { type: 'CONTINUED' },
  { type: 'PAGE', kind: 'checkout-payment' },
  { type: 'STEP_DONE', step: 'payment', status: 'done' },
  { type: 'PAY_READY' },
];

describe('fsm', () => {
  it('walks the happy path to READY_TO_PAY and records data', () => {
    const { run, errors } = transitionAll(makeRun(), HAPPY, T0 + 1);
    expect(errors).toEqual([]);
    expect(run.state).toBe('READY_TO_PAY');
    expect(run.size).toBe('M');
    expect(run.price).toEqual({ amount: 799, currency: 'CZK' });
    expect(run.checkout).toEqual({ address: 'done', payment: 'done' });
    expect(run.history.map((h) => h.to)).toContain('IN_CART');
    expect(run.history).toHaveLength(HAPPY.length + 1); // + START
  });

  it('is immutable: the input run is not modified', () => {
    const r0 = makeRun();
    const snapshot = structuredClone(r0);
    transition(r0, { type: 'PAGE', kind: 'product' }, T0);
    expect(r0).toEqual(snapshot);
  });

  it('rejects events that are invalid in the current state', () => {
    const r = transition(makeRun(), { type: 'ADDED_TO_CART' }, T0);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/invalid event ADDED_TO_CART in state IN_STOCK/);
  });

  it('cannot place an order without being READY_TO_PAY', () => {
    const { run } = transitionAll(makeRun(), HAPPY.slice(0, 8), T0);
    expect(run.state).toBe('CHECKOUT');
    expect(transition(run, { type: 'ORDER_SUBMITTED' }, T0).ok).toBe(false);
  });

  it('FAIL and ABORT are accepted from every non-terminal state', () => {
    for (const s of RUN_STATES) {
      const r = { ...makeRun(), state: s };
      const res = transition(r, { type: 'FAIL', code: 'TIMEOUT', reason: 'x' }, T0);
      const terminal = s === 'ORDER_PLACED' || s === 'FAILED' || s === 'ABORTED';
      expect(res.ok).toBe(!terminal);
      if (res.ok) {
        expect(res.run.state).toBe('FAILED');
        expect(res.run.failure).toEqual({ code: 'TIMEOUT', reason: 'x' });
      }
    }
  });

  it('terminal states accept nothing', () => {
    expect(allowedEvents('FAILED')).toEqual([]);
    expect(allowedEvents('ORDER_PLACED')).toEqual([]);
  });

  it('STOPPED_AT_PAY → order confirmation (you clicked pay yourself) → ORDER_PLACED', () => {
    const { run } = transitionAll(
      makeRun(),
      [...HAPPY, { type: 'STOPPED_AT_PAY', reason: 'autoPlaceOff' }],
      T0,
    );
    expect(run.state).toBe('STOPPED_AT_PAY');
    expect(run.stopReason).toBe('autoPlaceOff');
    const r = transition(run, { type: 'PAGE', kind: 'order-confirmation' }, T0);
    expect(r.ok && r.run.state).toBe('ORDER_PLACED');
  });

  it('caps history length', () => {
    let run = transitionAll(makeRun(), HAPPY.slice(0, 1), T0).run;
    for (let i = 0; i < HISTORY_CAP + 50; i++) {
      run = transitionAll(run, [{ type: 'PAGE', kind: 'product' }], T0).run;
    }
    expect(run.history).toHaveLength(HISTORY_CAP);
  });
});
