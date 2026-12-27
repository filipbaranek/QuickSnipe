// Selector probe: resolves every manifest key of the current page group and reports what
// matched. A precursor of the site health check, used while writing/verifying selectors.

import type { ProbeEntry } from '../core/messages';
import { maskText } from '../core/redact';
import type { PageSelectors } from '../core/selectors';
import { ManifestQuery, type LocaleTexts } from './query';
import { textOf } from './text';
import { isVisible } from './visibility';

export function probeSelectors(
  page: PageSelectors,
  doc: Document,
  texts: LocaleTexts,
  opts: { mask: boolean },
): ProbeEntry[] {
  const q = new ManifestQuery(page, doc, texts);
  return q.keys().map((key) => {
    const r = q.resolve(key);
    const spec = r.spec;
    const sample = textOf(r.elements.find(isVisible) ?? r.elements[0]).slice(0, 80);
    return {
      key,
      description: spec.description,
      optional: spec.optional ?? false,
      candidateIndex: r.candidateIndex,
      selectorUsed: r.selectorUsed,
      count: r.elements.length,
      visibleCount: r.elements.filter(isVisible).length,
      sampleText: sample ? (opts.mask ? maskText(sample) : sample) : undefined,
    };
  });
}
