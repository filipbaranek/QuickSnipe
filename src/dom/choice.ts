// Choice lists on checkout pages (saved addresses, delivery methods, saved cards): radio
// inputs, ARIA radios or plain clickable cards. These helpers read and change the selection
// without knowing which of those a shop uses.

import { labelOf } from './text';

const CHOICE_INPUT = 'input[type="radio"], input[type="checkbox"]';

/** Is this option currently selected? */
export function isChosen(el: Element): boolean {
  const input = el.matches(CHOICE_INPUT) ? el : el.querySelector(CHOICE_INPUT);
  if (input && 'checked' in input) return Boolean(input.checked);
  const aria = (e: Element) =>
    e.getAttribute('aria-checked') === 'true' ||
    e.getAttribute('aria-selected') === 'true' ||
    e.getAttribute('aria-pressed') === 'true';
  if (aria(el) || el.querySelector('[aria-checked="true"], [aria-selected="true"]')) return true;
  return /(^|\s)(is-)?(selected|active|checked)(\s|$)|--(selected|active|checked)\b/.test(
    el.getAttribute('class') ?? '',
  );
}

/** The element to click to select this option. */
export function choiceTarget(el: Element): Element {
  if (el.matches('input, button, label, [role="radio"], [role="option"]')) return el;
  return (
    el.querySelector('input[type="radio"], [role="radio"], label, button, [role="option"]') ?? el
  );
}

/** The option's visible text (for a bare radio input: its label's or parent's text). */
export function choiceText(el: Element): string {
  if (el.matches('input')) {
    const id = el.getAttribute('id');
    const label =
      el.closest('label') ??
      (id ? el.ownerDocument.querySelector(`label[for="${CSS.escape(id)}"]`) : null) ??
      el.parentElement;
    return labelOf(label);
  }
  return labelOf(el);
}
