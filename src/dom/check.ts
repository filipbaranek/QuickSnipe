// Site check, page side: measures every selector of the manifest on the current page and lets
// core/health.ts judge it. Reads only; never clicks.

import { judgeSelector, type CheckResult, type SiteFingerprint } from '../core/health';
import type { PageGroup, PageSelectors } from '../core/selectors';
import { snippetOf } from './capture';
import { ManifestQuery, type LocaleTexts } from './query';
import { labelOf, matchesWords } from './text';
import { isEnabled, isVisible } from './visibility';

export function checkSelectors(
  group: PageGroup,
  page: PageSelectors,
  doc: Document,
  texts: LocaleTexts,
  opts: { mask: boolean; keys: (key: string) => boolean },
): CheckResult[] {
  const q = new ManifestQuery(page, doc, texts);
  return q
    .keys()
    .filter(opts.keys)
    .map((key) => {
      const r = q.resolve(key);
      const visible = r.elements.filter(isVisible);
      const first = visible[0] ?? r.elements[0];
      const words = r.spec.expect?.textKey ? q.words(r.spec.expect.textKey) : null;
      // For the report: the element itself, or where it should have been.
      const around =
        first ??
        (r.spec.within ? q.one(r.spec.within) : null) ??
        doc.querySelector('main') ??
        doc.body;
      const result = judgeSelector(
        `${group}.${key}`,
        r.spec,
        {
          count: r.elements.length,
          visibleCount: visible.length,
          candidateIndex: r.candidateIndex,
          selectorUsed: r.selectorUsed,
          texts: visible.map((e) => textOf(e, group)),
          enabled: first !== undefined && isEnabled(first),
          textOk: !words || (first !== undefined && matchesWords(labelOf(first), words)),
        },
        opts.mask,
      );
      if (result.status === 'fail') result.snippet = snippetOf(around, opts.mask);
      return result;
    });
}

/** Visible text, or an input's value (cart quantity). Checkout inputs are never read: one of
 *  them is the CVV field. */
function textOf(el: Element, group: PageGroup): string {
  if (el instanceof HTMLInputElement) return group === 'checkout' ? '' : el.value;
  return labelOf(el);
}

/** Lightweight identity of the site's front end, for change detection. */
export function siteFingerprint(
  page: PageSelectors,
  doc: Document,
  texts: LocaleTexts,
): SiteFingerprint {
  const q = new ManifestQuery(page, doc, texts);
  const structure: Record<string, number> = {};
  for (const key of q.keys()) {
    if (q.spec(key).stable) structure[key] = q.resolve(key).candidateIndex;
  }
  const bundles = Array.from(doc.querySelectorAll('script[src]'))
    .map((s) => (s.getAttribute('src') ?? '').split(/[?#]/)[0]?.split('/').pop() ?? '')
    .filter((n) => n.endsWith('.js'));
  const buildId =
    doc.querySelector('meta[name="build-id"], meta[name="version"]')?.getAttribute('content') ??
    undefined;
  return { buildId, bundles: [...new Set(bundles)].sort().slice(0, 60), structure };
}
