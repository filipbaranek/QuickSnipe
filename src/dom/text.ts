/** Visible-ish text of an element, whitespace-collapsed. */
export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  const raw = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return raw.replace(/\s+/g, ' ').trim();
}

/** Text, else aria-label, else title: roughly what a screen reader announces. Lets text-based
 *  selectors also find icon-only buttons (e.g. a trash icon with aria-label="Remove"). */
export function labelOf(el: Element | null | undefined): string {
  if (!el) return '';
  return (
    textOf(el) ||
    (el.getAttribute('aria-label') ?? '').trim() ||
    (el.getAttribute('title') ?? '').trim()
  );
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '') // strip diacritics: "Přidat" ~ "Pridat"
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** True if `text` equals one of the words, or starts with one followed by a word break.
 *  Case- and diacritics-insensitive. */
export function matchesWords(text: string, words: readonly string[]): boolean {
  const t = fold(text);
  return words.some((w) => {
    const f = fold(w);
    return f.length > 0 && (t === f || (t.startsWith(f) && /[\s\p{P}]/u.test(t[f.length] ?? '')));
  });
}

/** True if `text` contains one of the words/phrases as whole words (case/diacritics-insensitive):
 *  "Doručenie domov – 3,95 €" contains "domov", but "Obchodné podmienky" doesn't contain "obchod". */
export function includesWords(text: string, words: readonly string[]): boolean {
  const t = fold(text);
  return words.some((w) => {
    const f = fold(w);
    if (!f) return false;
    for (let i = t.indexOf(f); i >= 0; i = t.indexOf(f, i + 1)) {
      const before = t[i - 1] ?? ' ';
      const after = t[i + f.length] ?? ' ';
      if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    }
    return false;
  });
}

/** Folded substring test (case/diacritics-insensitive), no word boundaries. */
export function containsFolded(text: string, part: string): boolean {
  const p = fold(part);
  return p.length > 0 && fold(text).includes(p);
}
