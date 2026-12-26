// Redaction applied to every log line and every HTML snippet before it is stored or shown.
// Defence in depth: code should never pass secrets to the logger in the first place.

export const REDACTED = '[REDACTED]';

const SENSITIVE_KEY =
  /(cvv|cvc|csc|password|passwd|passphrase|secret|^pin$|card.?number|^pan$|iban|token|authorization|cookie)/i;
const EMAIL_RE = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const CARD_CANDIDATE_RE = /\b\d(?:[ -]?\d){12,18}\b/g;

function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces letters with x and digits with 0, keeping layout. Used for checkout-page snippets,
 *  which contain your name, address and card digits. */
export function maskText(s: string): string {
  return s.replace(/\p{L}/gu, 'x').replace(/\p{N}/gu, '0');
}

export class Redactor {
  private secrets = new Set<string>();

  /** Registers a runtime secret value (e.g. the decrypted CVV) to be scrubbed wherever it appears. */
  addSecret(value: string): void {
    if (value.length >= 3) this.secrets.add(value);
  }
  clearSecrets(): void {
    this.secrets.clear();
  }

  text(s: string): string {
    let out = s;
    for (const sec of this.secrets) {
      // Whole-token match so a CVV "123" doesn't mangle "51234".
      out = out.replace(
        new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(sec)}(?![\\p{L}\\p{N}])`, 'gu'),
        REDACTED,
      );
    }
    out = out.replace(EMAIL_RE, '[EMAIL]');
    out = out.replace(CARD_CANDIDATE_RE, (m) => (luhnValid(m.replace(/\D/g, '')) ? '[CARD]' : m));
    return out;
  }

  /** Deep copy with sensitive keys removed and strings scrubbed. Safe on cycles. */
  value(v: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
    if (typeof v === 'string') return this.text(v);
    if (typeof v !== 'object' || v === null) return v;
    if (depth > 6) return '[…]';
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (v instanceof Error) return { name: v.name, message: this.text(v.message) };
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => this.value(x, depth + 1, seen));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : this.value(x, depth + 1, seen);
    }
    return out;
  }
}
