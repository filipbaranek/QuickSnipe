/** True if the page has a real layout engine (false in happy-dom unit tests, where every box
 *  is 0×0). When false, visibility falls back to CSS-only checks. */
function hasLayout(doc: Document): boolean {
  const body = doc.body as HTMLElement | null;
  return !!body && body.getBoundingClientRect().width > 0;
}

function styleHidden(el: Element): boolean {
  const view = el.ownerDocument.defaultView;
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    if (cur instanceof HTMLElement && cur.hidden) return true;
    const st = view?.getComputedStyle(cur);
    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
      return true;
    }
  }
  return false;
}

/** Visible to a user: connected, not hidden by CSS, and (in a real browser) has a box. */
export function isVisible(el: Element): boolean {
  if (!el.isConnected || styleHidden(el)) return false;
  if (!hasLayout(el.ownerDocument)) return true;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** Not disabled via the `disabled` property/attribute or aria-disabled. */
export function isEnabled(el: Element): boolean {
  if ((el as HTMLButtonElement).disabled === true) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  return !el.closest('fieldset[disabled]');
}
