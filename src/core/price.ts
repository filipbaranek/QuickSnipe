import type { Price } from './types';

// Order matters: longer tokens first so "Kč" wins over a stray "K".
const CURRENCY_TOKENS: [RegExp, string][] = [
  [/Kč|CZK/i, 'CZK'],
  [/€|EUR/i, 'EUR'],
  [/zł|PLN/i, 'PLN'],
  [/£|GBP/i, 'GBP'],
  [/\bFt\b|HUF/i, 'HUF'],
  [/\blei\b|RON/i, 'RON'],
  [/CHF/i, 'CHF'],
  [/SEK/i, 'SEK'],
  [/DKK/i, 'DKK'],
  [/NOK/i, 'NOK'],
  [/USD|US\$|\$/i, 'USD'],
];

/**
 * Parses a displayed price such as "1 299 Kč", "29,95 EUR", "€1,299.00" or "1.299,00 €".
 * Returns null if no plausible amount is found.
 */
export function parsePrice(text: string): Price | null {
  const t = text.replace(/[\u00a0\u202f]/g, ' ');
  const m = /\d[\d .,']*/.exec(t);
  if (!m) return null;
  const amount = parseAmount(m[0].trim());
  if (amount === null || !Number.isFinite(amount) || amount <= 0) return null;
  const currency = CURRENCY_TOKENS.find(([re]) => re.test(t))?.[1] ?? '';
  return { amount, currency };
}

function parseAmount(raw: string): number | null {
  let s = raw.replace(/[ ']/g, '').replace(/[.,]$/, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    // Both present: the last one is the decimal separator.
    const dec = lastDot > lastComma ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    s = s.split(thou).join('').replace(dec, '.');
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const parts = s.split(sep);
    const tail = parts[parts.length - 1] ?? '';
    // One separator followed by 1–2 digits → decimal ("29,95"). Otherwise thousands ("1.299").
    s = parts.length === 2 && tail.length <= 2 ? parts.join('.') : parts.join('');
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}
