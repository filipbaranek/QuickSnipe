// "Capture page": a cleaned-up copy of the current DOM for sending to whoever updates the
// selectors. Removes scripts, styles, SVG paths, inline styles, input values and URL query
// strings; scrubs emails/card numbers everywhere; and with `mask` replaces ALL text with x/0
// (use it on cart/checkout pages: they show your name, address and card digits).

import { maskText, Redactor } from '../core/redact';

const DROP =
  'script, style, noscript, link, meta, iframe, template, object, embed, canvas, video, audio, picture source';
const KEEP_ATTR =
  /^(id|class|role|type|name|href|src|alt|title|for|disabled|hidden|tabindex|aria-.*|data-qa.*|data-testid|data-name|data-.*id|data-.*state|data-.*status|placeholder|checked|selected|value)$/i;
const TEXT_ATTRS = ['alt', 'title', 'placeholder', 'aria-label', 'aria-description', 'value'];

/** Cleaned HTML of one element, cut to `max` characters (site-check reports). */
export function snippetOf(el: Element, mask: boolean, max = 1500): string {
  const html = cleanClone(el, mask).outerHTML.replace(/\s*\n\s*/g, '\n');
  return html.length > max
    ? `${html.slice(0, max)}\n… (${html.length - max} more characters)`
    : html;
}

export function captureHtml(doc: Document, opts: { mask: boolean; note?: string }): string {
  const clone = cleanClone(doc.documentElement, opts.mask);
  const header = [
    'QuickSnipe page capture',
    `url: ${stripQuery(doc.location?.href ?? '')}`,
    `captured: ${new Date().toISOString()}`,
    `text masked: ${opts.mask}`,
    opts.note ?? '',
    'Review before sharing: product/cart pages may still show your name in the header.',
  ]
    .filter(Boolean)
    .join('\n  ');
  return `<!--\n  ${header}\n-->\n${clone.outerHTML.replace(/\n\s*\n+/g, '\n')}`;
}

function cleanClone(source: Element, mask: boolean): Element {
  const doc = source.ownerDocument;
  const clone = source.cloneNode(true) as Element;
  const redactor = new Redactor();

  clone.querySelectorAll(DROP).forEach((e) => e.remove());
  clone.querySelectorAll('svg').forEach((svg) => svg.replaceChildren());
  clone.querySelector('#quicksnipe-banner')?.remove();

  const walker = doc.createTreeWalker(clone, 0x80 /* SHOW_COMMENT */);
  const comments: Node[] = [];
  while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.parentNode?.removeChild(c));

  for (const el of [clone, ...Array.from(clone.querySelectorAll('*'))]) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name;
      if (!KEEP_ATTR.test(name)) {
        el.removeAttribute(name);
        continue;
      }
      let v = attr.value;
      if (name === 'value' && el.tagName === 'INPUT') v = ''; // never keep typed values
      if (name === 'href' || name === 'src') v = stripQuery(v);
      if (v.length > 200) v = `${v.slice(0, 200)}…`;
      v = redactor.text(v);
      if (mask && TEXT_ATTRS.includes(name)) v = maskText(v);
      el.setAttribute(name, v);
    }
  }

  const tw = doc.createTreeWalker(clone, 0x4 /* SHOW_TEXT */);
  while (tw.nextNode()) {
    const n = tw.currentNode;
    const t = redactor.text(n.nodeValue ?? '');
    n.nodeValue = mask ? maskText(t) : t;
  }

  return clone;
}

function stripQuery(u: string): string {
  try {
    const url = new URL(u, 'https://x.invalid');
    // keep v1 (Zara colour id): it's product identity, not personal data
    const v1 = url.searchParams.get('v1');
    return `${u.startsWith('http') ? url.origin : ''}${url.pathname}${v1 ? `?v1=${v1}` : ''}`;
  } catch {
    return u.split('?')[0] ?? '';
  }
}
