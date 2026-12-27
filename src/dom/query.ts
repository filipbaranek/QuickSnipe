// Resolves selector-manifest keys against the live DOM. Shop-agnostic: used by drivers,
// the selector probe, and (later) the site health checks.

import { DriverError } from '../core/errors';
import type { PageSelectors, SelectorSpec } from '../core/selectors';
import { labelOf, matchesWords } from './text';
import { isVisible } from './visibility';
import { waitFor } from './wait';

export interface Resolution {
  key: string;
  spec: SelectorSpec;
  elements: Element[];
  /** -1 if no candidate matched. */
  candidateIndex: number;
  selectorUsed?: string | undefined;
}

export type LocaleTexts = Readonly<Record<string, readonly string[]>>;

export class ManifestQuery<K extends string = string> {
  constructor(
    private readonly page: PageSelectors,
    private readonly doc: Document,
    private readonly texts: LocaleTexts = {},
  ) {}

  spec(key: K): SelectorSpec {
    const s = this.page[key];
    if (!s) throw new DriverError('INTERNAL', `selector "${key}" missing from manifest`);
    return s;
  }

  keys(): K[] {
    return Object.keys(this.page) as K[];
  }

  words(textKey: string): readonly string[] {
    return this.texts[textKey] ?? [];
  }

  /** Tries the candidates in order; the first that matches anything wins. */
  resolve(key: K, root?: ParentNode): Resolution {
    const spec = this.spec(key);
    const roots: ParentNode[] = root
      ? [root]
      : spec.within
        ? this.resolve(spec.within as K).elements
        : [this.doc];
    for (const [i, css] of spec.css.entries()) {
      let els: Element[];
      try {
        els = roots.flatMap((r) => Array.from(r.querySelectorAll(css)));
      } catch {
        continue; // invalid selector in the manifest: reported by the probe as not matching
      }
      if (spec.textKey) {
        const words = this.words(spec.textKey);
        els = els.filter((e) => matchesWords(labelOf(e), words));
      }
      if (spec.notTextKey) {
        const keys = typeof spec.notTextKey === 'string' ? [spec.notTextKey] : spec.notTextKey;
        const not = keys.flatMap((k) => this.words(k));
        els = els.filter((e) => !matchesWords(labelOf(e), not));
      }
      if (els.length)
        return { key, spec, elements: unique(els), candidateIndex: i, selectorUsed: css };
    }
    return { key, spec, elements: [], candidateIndex: -1 };
  }

  all(key: K, root?: ParentNode): Element[] {
    return this.resolve(key, root).elements;
  }

  /** First visible match, else first match, else null. */
  one(key: K, root?: ParentNode): Element | null {
    const els = this.all(key, root);
    return els.find(isVisible) ?? els[0] ?? null;
  }

  visible(key: K, root?: ParentNode): Element | null {
    return this.all(key, root).find(isVisible) ?? null;
  }

  /** Waits until a visible match exists. */
  wait(key: K, timeoutMs: number, root?: ParentNode): Promise<Element> {
    return waitFor(() => this.visible(key, root), {
      timeoutMs,
      description: this.spec(key).description,
    });
  }
}

function unique(els: Element[]): Element[] {
  return [...new Set(els)];
}
