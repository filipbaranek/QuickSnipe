// Selector manifest format: every CSS selector a shop adapter uses lives in ONE file per shop,
// with a version and last-verified date. Shops change their HTML; this is what breaks most,
// so it is kept separate from the logic and is the first place to look when a check fails.

import type { PageKind } from './types';

export interface SelectorExpect {
  /** 'one' = exactly one match; 'oneOrMore' = at least one. */
  count?: 'one' | 'oneOrMore';
  visible?: boolean;
  enabled?: boolean;
  /** Text should match one of the locale words under this key (e.g. "addToCart"). */
  textKey?: string;
  /** Content sanity check. */
  looksLike?: 'size' | 'price' | 'nonEmpty';
}

export interface SelectorSpec {
  description: string;
  /** Candidate selectors in priority order. Prefer data-qa-* → aria/role → classes. The first
   *  candidate that matches anything wins; the probe/health check reports which one it was. */
  css: readonly string[];
  /** Key of another spec on the same page: search only inside its elements. */
  within?: string;
  /** Keep only elements whose text (or aria-label/title) matches the locale words under this
   *  key. Matching is by prefix ("Add" matches "Add to bag"), so … */
  textKey?: string;
  /** … drop elements matching these words, e.g. "Continue shopping" for a "Continue" key. */
  notTextKey?: string | readonly string[];
  /** Missing is acceptable (e.g. a low-stock badge). */
  optional?: boolean;
  /** On every page of this kind, whatever the product: used to notice site changes. */
  stable?: boolean;
  /** Only on the page once the size selector is open; the site check opens it first. */
  revealedBy?: 'sizes';
  expect?: SelectorExpect;
}

export type PageSelectors = Readonly<Record<string, SelectorSpec>>;
export type PageGroup = 'product' | 'cart' | 'checkout';

export interface SelectorManifest {
  version: number;
  /** ISO date of the last check against the live site. */
  lastVerified: string;
  /** Region/locale it was verified on, e.g. "sk/sk". */
  verifiedOn: string;
  status: 'UNVERIFIED' | 'PARTIAL' | 'VERIFIED';
  pages: Readonly<Partial<Record<PageGroup, PageSelectors>>>;
}

/** Identity function that keeps literal key types (for autocompletion of selector keys). */
export function defineManifest<const M extends SelectorManifest>(m: M): M {
  return m;
}

export function pageGroupOf(kind: PageKind): PageGroup | null {
  if (kind === 'product') return 'product';
  if (kind === 'cart') return 'cart';
  if (kind === 'checkout' || kind.startsWith('checkout-')) return 'checkout';
  return null;
}
