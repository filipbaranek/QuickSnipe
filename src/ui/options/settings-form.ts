// Renders a form from FieldDescriptors. Every change is saved right away; the background
// validates it, and an invalid value is reported next to the field and not stored.

import type { FieldDescriptor } from '../../core/adapter';
import { sendToBackground } from '../../core/messages';
import { formatField, getPath, parseField } from '../../core/settings/fields';
import { errorText, h } from '../shared/dom';

type Input = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export interface SettingsForm {
  el: HTMLElement;
  /** Shows new values, except in the field you're editing. */
  update(values: unknown): void;
}

export function settingsForm(
  scope: string,
  fields: readonly FieldDescriptor[],
  /** Return false to cancel a change (e.g. a declined confirmation). */
  confirmChange: (path: string, value: unknown) => boolean = () => true,
): SettingsForm {
  const inputs = new Map<string, { field: FieldDescriptor; input: Input }>();
  let current: unknown = {};

  const show = (field: FieldDescriptor, input: Input) => {
    const v = getPath(current, field.path);
    if (input instanceof HTMLInputElement && input.type === 'checkbox') input.checked = v === true;
    else input.value = formatField(field.kind, v);
  };

  const rows = fields.map((field) => {
    const id = `${scope}-${field.path.replace('.', '-')}`;
    const input = makeInput(field, id);
    const state = h('span', { class: 'state', role: 'status' });
    inputs.set(field.path, { field, input });
    input.addEventListener('change', () => {
      const raw =
        input instanceof HTMLInputElement && input.type === 'checkbox'
          ? input.checked
          : input.value;
      const value = parseField(field.kind, raw);
      if (!confirmChange(field.path, value)) {
        show(field, input);
        return;
      }
      sendToBackground('settings.set', { scope, path: field.path, value }).then(
        () => {
          state.className = 'state ok';
          state.textContent = 'Saved';
          setTimeout(() => (state.textContent = ''), 1500);
        },
        (e: unknown) => {
          state.className = 'state error';
          state.textContent = `Not saved: ${errorText(e)}`;
        },
      );
    });
    return h(
      'div',
      { class: 'setting' },
      h('label', { for: id }, field.label),
      input,
      field.help && h('small', {}, field.help),
      state,
    );
  });

  return {
    el: h('div', {}, ...rows),
    update(values) {
      current = values;
      for (const { field, input } of inputs.values()) {
        if (document.activeElement !== input || input instanceof HTMLSelectElement) {
          show(field, input);
        } else if (input instanceof HTMLInputElement && input.type === 'checkbox') {
          show(field, input);
        }
      }
    },
  };
}

function makeInput(field: FieldDescriptor, id: string): Input {
  const common = { id, placeholder: field.placeholder };
  switch (field.kind) {
    case 'boolean':
      return h('input', { id, type: 'checkbox' });
    case 'select':
      return h(
        'select',
        { id },
        ...(field.options ?? []).map((o) => h('option', { value: o.value }, o.label)),
      );
    case 'wordMap':
      return h('textarea', { ...common, rows: 3 });
    case 'number':
      return h('input', { ...common, type: 'number' });
    default:
      return h('input', { ...common, type: field.kind === 'url' ? 'url' : 'text' });
  }
}
