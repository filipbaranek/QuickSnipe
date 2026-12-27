// The add/edit form for a watch item, shared by the popup ("add current product") and options.

import type { ItemInput } from '../../core/messages';
import { dropTrigger } from '../../core/items';
import type { WatchItem } from '../../core/settings/schema';
import type { SizeOption } from '../../core/types';
import { action, h } from './dom';
import { fromLocalInput, parseSizes, toLocalInput } from './view';

export interface ItemFormOptions {
  item?: WatchItem | undefined;
  url?: string | undefined;
  label?: string | undefined;
  /** Sizes read from the page, shown as buttons. */
  sizes?: SizeOption[] | undefined;
  pricePlaceholder?: string | undefined;
  /** Show the address field (options page). */
  editUrl?: boolean;
  save: (input: ItemInput) => Promise<unknown>;
  cancel: () => void;
}

const field = (label: string, input: HTMLElement, help?: string) =>
  h('label', { class: 'field' }, h('span', {}, label), input, help && h('small', {}, help));

export function itemForm(o: ItemFormOptions): HTMLElement {
  const { item } = o;
  const drop = item && dropTrigger(item);
  const url = h('input', { type: 'url', name: 'url', value: item?.url ?? o.url ?? '' });
  const label = h('input', {
    type: 'text',
    name: 'label',
    placeholder: 'taken from the address',
    value: item?.label ?? o.label ?? '',
  });
  const sizes = h('input', {
    type: 'text',
    name: 'sizes',
    placeholder: 'M, L, S',
    value: item?.sizes.join(', ') ?? '',
  });
  const quantity = h('input', {
    type: 'number',
    name: 'quantity',
    min: 1,
    max: 10,
    value: item?.quantity ?? 1,
  });
  const maxPrice = h('input', {
    type: 'text',
    inputmode: 'decimal',
    name: 'maxPrice',
    placeholder: o.pricePlaceholder ?? 'no limit',
    value: item?.maxPrice ?? '',
  });

  const chips = h('div', { class: 'chips' });
  const drawChips = () => {
    const picked = parseSizes(sizes.value);
    chips.replaceChildren(
      ...(o.sizes ?? []).map((s) => {
        const pos = picked.indexOf(s.label);
        return h(
          'button',
          {
            type: 'button',
            class: `chip${pos >= 0 ? ' on' : ''}${s.available ? '' : ' sold-out'}`,
            title: s.available ? 'in stock' : 'sold out',
            onclick: () => {
              sizes.value = (
                pos >= 0 ? picked.filter((p) => p !== s.label) : [...picked, s.label]
              ).join(', ');
              drawChips();
            },
          },
          pos >= 0 ? `${pos + 1}. ${s.label}` : s.label,
        );
      }),
    );
  };
  sizes.addEventListener('input', drawChips);
  drawChips();

  const has = (kind: string, byDefault: boolean) =>
    item ? item.triggers.some((t) => t.kind === kind) : byDefault;
  const check = (name: string, checked: boolean) => h('input', { type: 'checkbox', name, checked });
  const restock = check('restock', has('restock', true));
  const onOpen = check('onPageOpen', has('onPageOpen', false));
  const timed = check('timedDrop', has('timedDrop', false));
  const num = (name: string, value: number, min: number, max: number) =>
    h('input', { type: 'number', name, value, min, max });
  const at = h('input', {
    type: 'datetime-local',
    name: 'dropAt',
    step: 1,
    value: drop ? toLocalInput(drop.at) : '',
  });
  const lead = num('leadSec', drop?.leadSec ?? 120, 30, 900);
  const refresh = num('refreshSec', drop?.refreshSec ?? 5, 3, 60);
  const windowMin = num('windowMin', drop?.windowMin ?? 10, 1, 30);
  const dropFields = h(
    'div',
    { class: 'drop-fields' },
    field('Drop time (your local time)', at),
    field('Open the page before (s)', lead),
    field('Then reload every (s)', refresh, 'at least 3'),
    field('Give up after (min)', windowMin),
  );
  const showDrop = () => (dropFields.hidden = !timed.checked);
  timed.addEventListener('change', showDrop);
  showDrop();

  const read = (): ItemInput => {
    const list = parseSizes(sizes.value);
    if (!list.length) throw new Error('Enter at least one size.');
    const price = maxPrice.value.trim().replace(',', '.');
    if (price && !(Number(price) > 0)) throw new Error('The max price is not a number.');
    const triggers: unknown[] = [];
    if (restock.checked) triggers.push({ kind: 'restock' });
    if (onOpen.checked) triggers.push({ kind: 'onPageOpen' });
    if (timed.checked) {
      const t = fromLocalInput(at.value);
      if (t === null) throw new Error('Enter the drop time.');
      if (t < Date.now() && t !== drop?.at) throw new Error('The drop time is in the past.');
      triggers.push({
        kind: 'timedDrop',
        at: t,
        leadSec: Number(lead.value),
        refreshSec: Number(refresh.value),
        windowMin: Number(windowMin.value),
      });
    }
    if (!triggers.length) throw new Error('Choose at least one trigger.');
    return {
      id: item?.id,
      url: url.value.trim(),
      label: label.value,
      sizes: list,
      quantity: Number(quantity.value),
      maxPrice: price ? Number(price) : undefined,
      enabled: item?.enabled ?? true,
      triggers,
    };
  };
  const tick = (input: HTMLElement, text: string) => h('label', { class: 'tick' }, input, text);

  return h(
    'form',
    { class: 'item-form', onsubmit: (e) => e.preventDefault() },
    o.editUrl && field('Product page address', url),
    field('Name', label),
    chips,
    field('Sizes, preferred first', sizes),
    h('div', { class: 'row' }, field('Quantity', quantity), field('Max price', maxPrice)),
    h(
      'fieldset',
      {},
      h('legend', {}, 'Buy when'),
      tick(restock, 'it is back in stock'),
      tick(onOpen, 'I open the product page'),
      tick(timed, 'a drop starts at a set time'),
      dropFields,
    ),
    h(
      'div',
      { class: 'row buttons' },
      action('Save', async () => o.save(read()), { class: 'primary' }),
      h('button', { type: 'button', onclick: o.cancel }, 'Cancel'),
    ),
  );
}
