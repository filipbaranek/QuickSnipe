// Tiny DOM builder. Text always goes in as text nodes, never as HTML, so names or messages
// coming from a shop page can't inject markup into the extension's own pages.

type Child = Node | string | number | false | null | undefined;
type Props = Record<string, string | number | boolean | undefined | ((e: Event) => void)>;

/** h('button', { class: 'primary', onclick: fn }, 'Save') */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  el.append(
    ...children.flatMap((c) => (c || c === 0 ? [typeof c === 'number' ? String(c) : c] : [])),
  );
  return el;
}

export function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing in the page`);
  return el;
}

/** Runs an async UI action: disables the button meanwhile, shows a failure next to it. */
export function action(label: string, fn: () => Promise<unknown>, props: Props = {}): HTMLElement {
  const error = h('span', { class: 'error', role: 'alert' });
  const button = h(
    'button',
    {
      type: 'button',
      ...props,
      onclick: () => {
        button.disabled = true;
        error.textContent = '';
        fn()
          .catch((e: unknown) => {
            error.textContent = errorText(e);
          })
          .finally(() => {
            button.disabled = false;
          });
      },
    },
    label,
  );
  return h('span', { class: 'action' }, button, error);
}

export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
