import { describe, expect, it } from 'vitest';
import { transitionAll, type RunEvent } from '../../src/core/fsm';
import {
  betterResult,
  checkState,
  compareFingerprints,
  FAILED_RETRY_MS,
  judgeSelector,
  LOAD_RETRY_MS,
  overallOf,
  PAGE_LOAD_CHECK,
  reportToMarkdown,
  resultsFromRun,
  type CheckResult,
  type ElementFacts,
  type HealthReport,
  type ShopHealth,
} from '../../src/core/health';
import type { SelectorSpec } from '../../src/core/selectors';
import { makeRun, T0 } from '../helpers/runs';

const spec = (over: Partial<SelectorSpec> = {}): SelectorSpec => ({
  description: 'thing',
  css: ['.a', '.b'],
  expect: { count: 'one', visible: true },
  ...over,
});
const facts = (over: Partial<ElementFacts> = {}): ElementFacts => ({
  count: 1,
  visibleCount: 1,
  candidateIndex: 0,
  selectorUsed: '.a',
  texts: ['M'],
  enabled: true,
  textOk: true,
  ...over,
});
const judge = (s: Partial<SelectorSpec>, f: Partial<ElementFacts>, mask = false) =>
  judgeSelector('product.x', spec(s), facts(f), mask);
const r = (id: string, status: CheckResult['status']): CheckResult => ({
  id,
  status,
  title: id,
  message: 'm',
});

describe('judgeSelector', () => {
  it('pass, missing, hidden, ambiguous, disabled, wrong text', () => {
    expect(judge({}, {}).status).toBe('pass');
    expect(judge({}, { count: 0, visibleCount: 0, texts: [] })).toMatchObject({
      status: 'fail',
      message: 'not found (tried 2 selectors)',
    });
    expect(judge({}, { visibleCount: 0 }).message).toBe('found, but not visible');
    expect(judge({}, { count: 3, visibleCount: 3 }).message).toContain('ambiguous: 3');
    expect(judge({ expect: { enabled: true } }, { enabled: false }).status).toBe('fail');
    expect(
      judge({ expect: { textKey: 'addToCart' } }, { textOk: false, texts: ['Kúpiť'] }),
    ).toMatchObject({ status: 'fail', message: 'unexpected text', found: 'Kúpiť' });
  });

  it('warns when only a fallback selector works', () => {
    expect(judge({}, { candidateIndex: 1 })).toMatchObject({ status: 'warn' });
  });

  it('checks the content: sizes, prices', () => {
    const size = { expect: { looksLike: 'size' as const } };
    expect(judge(size, { texts: ['S', 'M', 'EU 42'] }).status).toBe('pass');
    expect(judge(size, { texts: ['S', 'Sprievodca veľkosťami'] }).status).toBe('warn');
    expect(judge(size, { texts: ['Sprievodca veľkosťami'] }).status).toBe('fail');
    const price = { expect: { looksLike: 'price' as const } };
    expect(judge(price, { texts: ['29,95 EUR'] }).status).toBe('pass');
    expect(judge(price, { texts: ['Novinka'] }).status).toBe('fail');
  });

  it('optional elements never fail: absent → skip, broken → warn', () => {
    expect(judge({ optional: true }, { count: 0, visibleCount: 0 }).status).toBe('skip');
    expect(judge({ optional: true }, { visibleCount: 0 }).status).toBe('warn');
  });

  it('masks what was found on private pages', () => {
    const res = judge({}, { texts: ['Hlavná 12, Bratislava'] }, true);
    expect(res.found).toBeDefined();
    expect(res.found).not.toMatch(/Hlavn|12|Bratislava/);
  });
});

describe('results', () => {
  it('overall: worst wins; nothing checked is a failure', () => {
    expect(overallOf([r('a', 'pass'), r('b', 'skip')])).toBe('pass');
    expect(overallOf([r('a', 'pass'), r('b', 'warn')])).toBe('warn');
    expect(overallOf([r('a', 'warn'), r('b', 'fail')])).toBe('fail');
    expect(overallOf([])).toBe('fail');
  });

  it('betterResult keeps the best verdict across checkout pages', () => {
    expect(betterResult(undefined, r('a', 'fail')).status).toBe('fail');
    expect(betterResult(r('a', 'fail'), r('a', 'pass')).status).toBe('pass');
    expect(betterResult(r('a', 'pass'), r('a', 'skip')).status).toBe('pass');
    expect(betterResult(r('a', 'pass'), r('a', 'fail')).status).toBe('pass');
    expect(betterResult(r('a', 'skip'), r('a', 'warn')).status).toBe('warn');
  });
});

describe('resultsFromRun', () => {
  const toCart: RunEvent[] = [
    { type: 'PAGE', kind: 'product' },
    { type: 'PRODUCT_OK', price: { amount: 29.95, currency: 'EUR' } },
    { type: 'SIZE_SELECTED', size: 'M' },
    { type: 'ADDED_TO_CART' },
    { type: 'PAGE', kind: 'cart' },
    { type: 'CART_CHECKED', verified: true, otherLines: 0 },
  ];
  const statuses = (events: RunEvent[]) => {
    const { run, errors } = transitionAll(makeRun({ purpose: 'healthCheck' }), events, T0);
    expect(errors).toEqual([]);
    return Object.fromEntries(resultsFromRun(run).map((x) => [x.id, x.status]));
  };

  it('complete walk: all steps pass; a step never recognized is a warning', () => {
    const res = statuses([
      ...toCart,
      { type: 'CHECKOUT_REQUESTED' },
      { type: 'PAGE', kind: 'checkout-delivery' },
      { type: 'STEP_DONE', step: 'delivery', status: 'done' },
      { type: 'CONTINUED' },
      { type: 'PAGE', kind: 'checkout-payment' },
      { type: 'STEP_DONE', step: 'payment', status: 'done' },
      { type: 'PAY_READY' },
      { type: 'STOPPED_AT_PAY', reason: 'healthCheck' },
    ]);
    expect(res).toEqual({
      'flow.add': 'pass',
      'flow.cart': 'pass',
      'flow.address': 'warn',
      'flow.delivery': 'pass',
      'flow.payment': 'pass',
      'flow.final': 'pass',
    });
  });

  it('failure: shown at the first step not reached, later steps are "not reached"', () => {
    const res = statuses([
      ...toCart,
      { type: 'FAIL', code: 'ELEMENT_NOT_FOUND', reason: 'no continue button' },
    ]);
    expect(res).toEqual({ 'flow.add': 'pass', 'flow.cart': 'fail', 'flow.final': 'skip' });
  });
});

describe('change detection', () => {
  const base = { bundles: ['main.1.js'], structure: { name: 0, price: 1 } };
  it('structure beats bundles; identical → null', () => {
    expect(compareFingerprints(base, base)).toBeNull();
    expect(compareFingerprints(base, { ...base, bundles: ['main.2.js'] })?.kind).toBe('bundles');
    expect(
      compareFingerprints(base, { bundles: ['main.2.js'], structure: { name: 0, price: -1 } }),
    ).toEqual({ kind: 'structure', details: 'page structure changed: price' });
  });
});

const report = (over: Partial<HealthReport> = {}): HealthReport => ({
  shopId: 'zara',
  level: 'quick',
  trigger: 'auto',
  startedAt: T0,
  durationMs: 1234,
  extensionVersion: '0.1.0',
  manifestVersion: 1,
  manifestStatus: 'UNVERIFIED',
  lastVerified: '0000-00-00',
  url: 'https://www.zara.com/sk/sk/x-p01234567.html?v1=1',
  results: [r('product.name', 'pass')],
  overall: 'pass',
  ...over,
});

describe('checkState', () => {
  const url = report().url;
  const state = (h: ShopHealth | undefined, over = {}) =>
    checkState(h, {
      referenceUrl: url,
      manifestVersion: 1,
      everyHours: 24,
      now: T0 + 1000,
      ...over,
    });
  const failed = (id: string) => ({ quick: report({ overall: 'fail', results: [r(id, 'fail')] }) });

  it('ok / unchecked / due', () => {
    expect(state({ quick: report() })).toBe('ok');
    expect(state({ quick: report({ overall: 'warn' }) })).toBe('ok');
    expect(state(undefined, { referenceUrl: null })).toBe('unchecked');
    expect(state(undefined)).toBe('due');
    expect(state({ quick: report() }, { manifestVersion: 2 })).toBe('due'); // selectors updated
    expect(state({ quick: report() }, { referenceUrl: `${url}2` })).toBe('due');
    expect(state({ quick: report() }, { now: T0 + 25 * 3_600_000 })).toBe('due');
    expect(state({ quick: report() }, { now: T0 + 25 * 3_600_000, everyHours: 0 })).toBe('ok');
  });

  it('a structure change makes it due, new bundles do not', () => {
    const at = T0 + 500;
    expect(state({ quick: report(), change: { kind: 'structure', at, details: '' } })).toBe('due');
    expect(state({ quick: report(), change: { kind: 'bundles', at, details: '' } })).toBe('ok');
  });

  it('failed: retried after an hour, or after 5 min if the page only failed to load', () => {
    expect(state(failed('product.name'))).toBe('failed');
    expect(state(failed('product.name'), { now: T0 + LOAD_RETRY_MS + 1 })).toBe('failed');
    expect(state(failed('product.name'), { now: T0 + FAILED_RETRY_MS + 1 })).toBe('due');
    expect(state(failed(PAGE_LOAD_CHECK), { now: T0 + LOAD_RETRY_MS + 1 })).toBe('due');
    expect(state(failed('x'), { now: T0 + 1e9, everyHours: 0 })).toBe('failed');
  });
});

it('reportToMarkdown: details only for problems, and always the limits', () => {
  const md = reportToMarkdown(
    report({
      overall: 'fail',
      results: [
        r('product.name', 'pass'),
        { ...r('product.price', 'fail'), selectorUsed: '.p', found: 'x', snippet: '<main></main>' },
      ],
    }),
  );
  expect(md).toContain('**FAIL**');
  expect(md).toContain('🟢 **product.name**');
  expect(md).toContain('```html\n<main></main>\n```');
  expect(md).toContain('cannot guarantee');
});
