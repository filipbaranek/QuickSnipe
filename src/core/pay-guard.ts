// Second line of defence for the place-order rule: a "continue" click on a checkout page must
// never hit the final pay button, even if a shop labels it in a way the selector manifest
// didn't anticipate. Drivers call this before clicking any checkout "continue" button.
// (The first line is flow.stopReason; this one guards against a misidentified button.)

/** Substrings (diacritics folded, lower case) that mark a pay / place-order action. */
const PAY_HINTS = [
  'zaplat', // sk/cs: zaplatiť, zaplatit
  'autoriz', // autorizovať/autorizovat platbu
  'authori', // authorize/authorise payment
  'objednat a', // objednať a zaplatiť
  'potvrdit a', // potvrdiť a zaplatiť
  'potvrdit objednavku',
  'dokoncit', // dokončiť nákup / objednávku
  'kupit', // kúpiť
  'koupit',
  'place order',
  'pay now',
  'confirm and pay',
  'confirm order',
  'complete purchase',
  'complete order',
  'buy now',
  'bezahlen',
  'zaplac', // pl
] as const;

const fold = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** True if a button label looks like it would pay / place the order. */
export function looksLikePayAction(label: string, extraPhrases: readonly string[] = []): boolean {
  const t = fold(label);
  if (!t) return false;
  return [...PAY_HINTS, ...extraPhrases.map(fold)].some((h) => h.length > 0 && t.includes(h));
}
