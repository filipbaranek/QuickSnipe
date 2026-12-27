/** Visible-ish text of an element, whitespace-collapsed. */
export function textOf(el: Element | null | undefined): string {
  if (!el) return '';
  const raw = (el as HTMLElement).innerText ?? el.textContent ?? '';
  return raw.replace(/\s+/g, ' ').trim();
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
