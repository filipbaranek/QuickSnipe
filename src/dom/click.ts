// Clicking in React-style UIs. React doesn't attach a listener to each button; it listens at
// the app root and routes bubbling events to components. Some components react to pointerdown
// or mousedown rather than click, so a bare el.click() isn't always enough. We dispatch the
// sequence a real mouse produces, with coordinates, bubbling through the whole tree.
//
// Note: events created by scripts are marked isTrusted=false. A site that checks that would
// ignore them; we deliberately do NOT try to work around that.

import { DriverError } from '../core/errors';
import { isEnabled } from './visibility';

export function robustClick(el: Element, what = 'element'): void {
  if (!el.isConnected) throw new DriverError('STEP_FAILED', `${what} is no longer on the page`);
  if (!isEnabled(el)) throw new DriverError('STEP_FAILED', `${what} is disabled`);

  el.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  const view = el.ownerDocument.defaultView ?? window;
  const base = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    clientX: r.left + r.width / 2,
    clientY: r.top + r.height / 2,
    button: 0,
  };
  const Pointer = view.PointerEvent ?? view.MouseEvent; // happy-dom may lack PointerEvent
  const pointer = (type: string) =>
    new Pointer(type, { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true });

  el.dispatchEvent(pointer('pointerover'));
  el.dispatchEvent(new view.MouseEvent('mouseover', base));
  el.dispatchEvent(pointer('pointerdown'));
  el.dispatchEvent(new view.MouseEvent('mousedown', { ...base, buttons: 1 }));
  if (el instanceof view.HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(pointer('pointerup'));
  el.dispatchEvent(new view.MouseEvent('mouseup', base));
  // click() runs the element's default action too (follow a link, submit a form).
  if (el instanceof view.HTMLElement) el.click();
  else el.dispatchEvent(new view.MouseEvent('click', base));
}
