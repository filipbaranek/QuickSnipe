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
