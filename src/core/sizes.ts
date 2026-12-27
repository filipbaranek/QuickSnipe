import type { SizeOption } from './types';

/** Canonical form for comparing size labels: "  eu 42 " → "EU 42", "m" → "M". */
export function normalizeSize(label: string): string {
  return label.normalize('NFKC').toUpperCase().replace(/\s+/g, ' ').trim();
}

/** Looser key: drops a leading/trailing "EU" so "EU 42" matches "42". */
function looseKey(label: string): string {
  return normalizeSize(label)
    .replace(/^EU\s*/, '')
    .replace(/\s*\(?EU\)?$/, '');
}

/** Same size, allowing "EU 42" ~ "42". */
export function sameSize(a: string, b: string): boolean {
  return normalizeSize(a) === normalizeSize(b) || looseKey(a) === looseKey(b);
}

export interface SizePick {
  /** The label exactly as the page shows it (use this to click). */
  label: string;
  /** The entry from the watch item's size list that matched. */
  wanted: string;
  /** 0 = preferred size, 1+ = fallback. */
  rank: number;
}

/** Picks the first size from `wanted` (preferred first, then fallbacks) that is available. */
export function pickSize(
  wanted: readonly string[],
  options: readonly SizeOption[],
): SizePick | null {
  const available = options.filter((o) => o.available);
  for (const [rank, w] of wanted.entries()) {
    const exact = available.find((o) => normalizeSize(o.label) === normalizeSize(w));
    const match = exact ?? available.find((o) => looseKey(o.label) === looseKey(w));
    if (match) return { label: match.label, wanted: w, rank };
  }
  return null;
}

const SIZE_PATTERNS: RegExp[] = [
  /^(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)$/, // letter sizes
  /^(XS|S|M|L|XL)\s*[-/]\s*(S|M|L|XL|XXL)$/, // "S-M", "M/L"
  /^(EU\s*)?\d{1,3}([.,]5)?(\s*\(?EU\)?)?$/, // 38, 42.5, EU 42
  /^\d{2}\s*\/\s*\d{2}$/, // 32/34
  /^W\d{2}\s*L\d{2}$/, // W32 L34
  /^\d{2,3}\s?[A-H]{1,2}$/, // bra sizes: 75B
  /^\d{1,2}(\s*-\s*\d{1,2})?\s*\p{L}+/u, // kids: "3-4 YEARS", "6 MĚSÍCŮ"
  /^(ONE SIZE|UNIQUE|UNI|OS|TU|JEDNA VELIKOST|JEDNA VEĽKOSŤ)$/,
];

/** Heuristic used by health checks: does this text look like a clothing/shoe size? */
export function looksLikeSize(label: string): boolean {
  const n = normalizeSize(label);
  return n.length > 0 && n.length <= 20 && SIZE_PATTERNS.some((re) => re.test(n));
}
