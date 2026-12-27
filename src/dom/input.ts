// Typing into React-controlled inputs. React tracks an input's last known value; setting
// `el.value = …` and firing nothing leaves React's state unchanged (the form still thinks the
// field is empty). We set the value through the native prototype setter, then fire the
// `input` and `change` events React listens for, so its onChange runs with the new value.

export function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const view = el.ownerDocument.defaultView ?? window;
  const proto =
    el instanceof view.HTMLTextAreaElement
      ? view.HTMLTextAreaElement.prototype
      : view.HTMLInputElement.prototype;
  el.focus({ preventScroll: true });
  // Calls the prototype's native `value` setter with `el` as receiver (bypasses any override).
  if (!Reflect.set(proto, 'value', value, el)) el.value = value;
  el.dispatchEvent(new view.Event('input', { bubbles: true }));
  el.dispatchEvent(new view.Event('change', { bubbles: true }));
  el.dispatchEvent(new view.FocusEvent('blur'));
}

/** Picks an <option> the way a user would (same React rules as above). */
export function chooseSelectOption(opt: HTMLOptionElement): void {
  const select = opt.closest('select');
  if (!select) return;
  const view = select.ownerDocument.defaultView ?? window;
  select.focus({ preventScroll: true });
  if (!Reflect.set(view.HTMLSelectElement.prototype, 'value', opt.value, select)) {
    select.value = opt.value;
  }
  select.dispatchEvent(new view.Event('input', { bubbles: true }));
  select.dispatchEvent(new view.Event('change', { bubbles: true }));
}
