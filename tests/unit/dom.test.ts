// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DriverError } from '../../src/core/errors';
import { defineManifest } from '../../src/core/selectors';
import { captureHtml } from '../../src/dom/capture';
import { robustClick } from '../../src/dom/click';
import { setInputValue } from '../../src/dom/input';
import { probeSelectors } from '../../src/dom/probe';
import { ManifestQuery } from '../../src/dom/query';
import { matchesWords } from '../../src/dom/text';
import { isVisible } from '../../src/dom/visibility';
import { waitFor } from '../../src/dom/wait';

afterEach(() => {
  document.body.innerHTML = '';
});

describe('waitFor', () => {
  it('resolves when the element appears later (MutationObserver)', async () => {
    setTimeout(() => {
      document.body.innerHTML = '<button id="b">ok</button>';
    }, 30);
    const el = await waitFor(() => document.getElementById('b'), {
      timeoutMs: 1000,
      description: 'button',
    });
    expect(el.textContent).toBe('ok');
  });

  it('rejects with ELEMENT_NOT_FOUND and the description on timeout', async () => {
    const p = waitFor(() => document.getElementById('nope'), {
      timeoutMs: 50,
      description: 'pay button',
    });
    await expect(p).rejects.toBeInstanceOf(DriverError);
    await expect(p).rejects.toThrow(/pay button/);
  });
});

describe('robustClick', () => {
  it('dispatches the full pointer/mouse sequence, bubbling', () => {
    document.body.innerHTML = '<div id="root"><button id="b">x</button></div>';
    const seen: string[] = [];
    const root = document.getElementById('root') as HTMLElement;
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      root.addEventListener(t, () => seen.push(t)); // React-style: listener at the root
    }
    robustClick(document.getElementById('b') as HTMLElement);
    expect(seen).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
  });

  it('refuses disabled elements', () => {
    document.body.innerHTML =
      '<button id="b" disabled>x</button><a id="a" aria-disabled="true">y</a>';
    expect(() => robustClick(document.getElementById('b') as HTMLElement, 'pay')).toThrow(
      /pay is disabled/,
    );
    expect(() => robustClick(document.getElementById('a') as HTMLElement)).toThrow(/disabled/);
  });
});

describe('setInputValue', () => {
  it('sets the value and fires input + change', () => {
    document.body.innerHTML = '<input id="i">';
    const el = document.getElementById('i') as HTMLInputElement;
    const onInput = vi.fn();
    const onChange = vi.fn();
    el.addEventListener('input', onInput);
    el.addEventListener('change', onChange);
    setInputValue(el, '123');
    expect(el.value).toBe('123');
    expect(onInput).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledOnce();
  });
});

describe('visibility and text', () => {
  it('hidden attribute / display:none on an ancestor → not visible', () => {
    document.body.innerHTML =
      '<div hidden><span id="a">a</span></div><div style="display:none"><span id="b">b</span></div><span id="c">c</span>';
    expect(isVisible(document.getElementById('a') as Element)).toBe(false);
    expect(isVisible(document.getElementById('b') as Element)).toBe(false);
    expect(isVisible(document.getElementById('c') as Element)).toBe(true);
  });

  it('matchesWords is case/diacritics-insensitive and respects word boundaries', () => {
    expect(matchesWords('PRIDAT', ['Přidat'])).toBe(true);
    expect(matchesWords('Add to bag', ['Add'])).toBe(true);
    expect(matchesWords('Address', ['Add'])).toBe(false);
  });
});

const manifest = defineManifest({
  version: 1,
  lastVerified: '2026-01-01',
  verifiedOn: 'test',
  status: 'UNVERIFIED',
  pages: {
    product: {
      list: { description: 'list', css: ['[data-qa="list"]', 'ul.list'] },
      item: { description: 'item', within: 'list', css: ['li'] },
      add: { description: 'add', css: ['button'], textKey: 'add' },
      missing: { description: 'missing', css: ['.nope', ':::invalid'], optional: true },
    },
  },
});

describe('ManifestQuery', () => {
  const q = () => new ManifestQuery(manifest.pages.product, document, { add: ['Add'] });

  it('uses the first matching candidate and reports which one', () => {
    document.body.innerHTML = '<ul class="list"><li>1</li><li>2</li></ul><li>outside</li>';
    const r = q().resolve('list');
    expect(r.candidateIndex).toBe(1);
    expect(r.selectorUsed).toBe('ul.list');
    expect(q().all('item')).toHaveLength(2); // `within` excludes the outer li
  });

  it('filters by locale words', () => {
    document.body.innerHTML = '<button>Size guide</button><button>Add</button>';
    expect(q().one('add')?.textContent).toBe('Add');
  });

  it('survives invalid selectors and reports no match', () => {
    expect(q().resolve('missing').candidateIndex).toBe(-1);
  });

  it('probe reports every key', () => {
    document.body.innerHTML = '<ul class="list"><li>M</li></ul><button>Add</button>';
    const entries = probeSelectors(
      manifest.pages.product,
      document,
      { add: ['Add'] },
      { mask: true },
    );
    expect(entries.map((e) => [e.key, e.count])).toEqual([
      ['list', 1],
      ['item', 1],
      ['add', 1],
      ['missing', 0],
    ]);
    expect(entries.find((e) => e.key === 'add')?.sampleText).toBe('xxx'); // masked
  });
});

describe('text-based selectors', () => {
  const page = defineManifest({
    version: 1,
    lastVerified: '',
    verifiedOn: '',
    status: 'UNVERIFIED',
    pages: {
      cart: {
        continue: {
          description: 'continue',
          css: ['button'],
          textKey: 'continue',
          notTextKey: 'continueShopping',
        },
        remove: { description: 'remove', css: ['button'], textKey: 'remove' },
      },
    },
  }).pages.cart;
  const texts = {
    continue: ['Pokračovať'],
    continueShopping: ['Pokračovať v nákupe'],
    remove: ['Odstrániť'],
  };

  it('notTextKey drops look-alikes ("Pokračovať v nákupe" is not "Pokračovať")', () => {
    document.body.innerHTML =
      '<button id="a">POKRAČOVAŤ V NÁKUPE</button><button id="b">Pokračovať</button>';
    const q = new ManifestQuery(page, document, texts);
    expect(q.all('continue').map((e) => e.id)).toEqual(['b']);
  });

  it('icon-only buttons match by aria-label', () => {
    document.body.innerHTML = '<button id="x" aria-label="Odstrániť"><svg></svg></button>';
    expect(new ManifestQuery(page, document, texts).one('remove')?.id).toBe('x');
  });
});

describe('captureHtml', () => {
  it('strips scripts/styles/inline styles/input values and scrubs emails', () => {
    document.body.innerHTML = `
      <script>secret()</script><style>.a{}</style>
      <div style="color:red" data-qa-action="add" onclick="x()">Hi jan@example.cz</div>
      <input value="Jan Novak" name="n"><a href="/cz/en/shop/cart?token=abc">cart</a>`;
    const html = captureHtml(document, { mask: false });
    expect(html).not.toMatch(/secret\(\)|\.a\{\}|color:red|onclick|Jan Novak|token=abc/);
    expect(html).toContain('data-qa-action="add"');
    expect(html).toContain('[EMAIL]');
  });

  it('mask replaces all text', () => {
    document.body.innerHTML = '<p>Jan Novák, 11000 Praha</p>';
    expect(captureHtml(document, { mask: true })).toContain('xxx xxxxx, 00000 xxxxx');
  });
});
