// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatField,
  GENERAL_FIELDS,
  getPath,
  parseField,
  setPath,
} from '../../src/core/settings/fields';
import { GeneralSettingsSchema } from '../../src/core/settings/schema';
import { SHOPS } from '../../src/shops/registry';
import { h } from '../../src/ui/shared/dom';
import {
  fromLocalInput,
  healthBadge,
  modeBadge,
  parseSizes,
  toLocalInput,
  until,
} from '../../src/ui/shared/view';
import { settingsForm } from '../../src/ui/options/settings-form';

describe('settings fields', () => {
  it('getPath / setPath: nested, non-mutating, undefined removes', () => {
    const o = { a: 1, delivery: { method: 'home', optionLabel: 'x' } };
    expect(getPath(o, 'delivery.method')).toBe('home');
    expect(getPath(o, 'nope.method')).toBeUndefined();
    expect(setPath(o, 'delivery.method', 'store')).toEqual({
      a: 1,
      delivery: { method: 'store', optionLabel: 'x' },
    });
    expect(o.delivery.method).toBe('home');
    expect(setPath(o, 'a', undefined)).toEqual({ delivery: o.delivery });
    expect(setPath(undefined, 'delivery.method', 'store')).toEqual({
      delivery: { method: 'store' },
    });
  });

  it('parseField', () => {
    expect(parseField('number', ' 45 ')).toBe(45);
    expect(parseField('number', '29,95')).toBe(29.95);
    expect(parseField('number', '')).toBeUndefined();
    expect(parseField('boolean', true)).toBe(true);
    const words = { addToCart: ['Pridať', 'Kúpiť'] };
    expect(parseField('wordMap', 'addToCart: Pridať, Kúpiť\nbroken line\nempty:')).toEqual(words);
    expect(formatField('wordMap', words)).toBe('addToCart: Pridať, Kúpiť');
  });

  it('every descriptor points at a real setting (typos would silently do nothing)', () => {
    const general = GeneralSettingsSchema.parse({});
    for (const f of GENERAL_FIELDS) expect(getPath(general, f.path), f.path).toBeDefined();
    for (const shop of SHOPS) {
      const defaults = shop.settings.schema.parse({});
      for (const f of shop.settings.fields) {
        if (f.path === 'pollIntervalSecOverride') continue; // optional, no default
        expect(getPath(defaults, f.path), `${shop.id}.${f.path}`).toBeDefined();
      }
    }
  });
});

describe('view helpers', () => {
  it('modeBadge: automatic ordering is only announced without dry run', () => {
    expect(modeBadge({ dryRun: true, autoPlaceOrder: true }).tone).toBe('ok');
    expect(modeBadge({ dryRun: false, autoPlaceOrder: true }).tone).toBe('bad');
    expect(modeBadge({ dryRun: false, autoPlaceOrder: false }).tone).toBe('warn');
  });

  it('healthBadge', () => {
    expect(healthBadge(undefined, 'due', true, 0).tone).toBe('busy');
    expect(healthBadge(undefined, 'unchecked', false, 0).tone).toBe('warn');
    expect(healthBadge(undefined, 'due', false, 0).label).toBe('not checked yet');
  });

  it('until, parseSizes, local date input', () => {
    expect(until(90_000, 0)).toBe('in 1 min 30 s');
    expect(until(0, 5)).toBe('now');
    expect(until(3 * 3_600_000, 0)).toBe('in 3 h 0 min');
    expect(parseSizes('M, l / S; m')).toEqual(['M', 'l', 'S']);
    const t = new Date(2026, 11, 31, 15, 0, 30).getTime();
    expect(toLocalInput(t)).toBe('2026-12-31T15:00:30');
    expect(fromLocalInput(toLocalInput(t))).toBe(t);
    expect(fromLocalInput('')).toBeNull();
  });
});

it('h(): shop text is inserted as text, never as markup', () => {
  const el = h('div', {}, '<img src=x onerror=alert(1)>', 0, false, undefined);
  expect(el.children).toHaveLength(0);
  expect(el.textContent).toBe('<img src=x onerror=alert(1)>0');
});

describe('settingsForm', () => {
  const sent: unknown[] = [];
  let reply: object = { ok: true, data: {} };
  beforeEach(() => {
    sent.length = 0;
    reply = { ok: true, data: {} };
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: (m: unknown) => {
          sent.push(m);
          return Promise.resolve(reply);
        },
      },
    });
    document.body.innerHTML = '';
  });
  afterEach(() => vi.unstubAllGlobals());

  const mount = (confirmChange?: () => boolean) => {
    const f = settingsForm('general', GENERAL_FIELDS, confirmChange);
    f.update(GeneralSettingsSchema.parse({}));
    document.body.append(f.el);
    const input = (path: string) =>
      document.getElementById(`general-${path.replace('.', '-')}`) as HTMLInputElement;
    return { f, input };
  };

  it('shows values and sends single-field changes', () => {
    const { input } = mount();
    expect(input('dryRun').checked).toBe(true);
    expect(input('pollIntervalSec').value).toBe('60');
    input('pollIntervalSec').value = '45';
    input('pollIntervalSec').dispatchEvent(new Event('change'));
    expect(sent).toEqual([
      { type: 'settings.set', scope: 'general', path: 'pollIntervalSec', value: 45 },
    ]);
  });

  it('reports a rejected value next to the field', async () => {
    reply = { ok: false, error: 'pollIntervalSec: too small' };
    const { input } = mount();
    input('pollIntervalSec').dispatchEvent(new Event('change'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('too small'));
  });

  it('a declined confirmation restores the old value and sends nothing', () => {
    const { input } = mount(() => false);
    input('autoPlaceOrder').checked = true;
    input('autoPlaceOrder').dispatchEvent(new Event('change'));
    expect(input('autoPlaceOrder').checked).toBe(false);
    expect(sent).toEqual([]);
  });
});
