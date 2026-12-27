import { checkState, reportToMarkdown, type HealthReport } from '../../core/health';
import { sendToBackground } from '../../core/messages';
import { GENERAL_FIELDS } from '../../core/settings/fields';
import type { WatchItem } from '../../core/settings/schema';
import type { AnyShopAdapter } from '../../core/adapter';
import { SHOPS, shopSettingsOf } from '../../shops/registry';
import { action, byId, h } from '../shared/dom';
import { itemForm } from '../shared/item-form';
import { watchState, type UiState } from '../shared/state';
import {
  ago,
  healthBadge,
  modeBadge,
  overallBadge,
  statusBadge,
  triggerText,
  type Badge,
} from '../shared/view';
import { settingsForm } from './settings-form';
import { vaultBody } from './vault-section';

const badge = (b: Badge) => h('span', { class: `badge ${b.tone}` }, b.label);
const drawn = new Map<string, string>();
/** Redraws only when the content changed (keeps focus, open details and half-made clicks). */
function draw(id: string, key: unknown, build: () => (Node | string)[]): void {
  const k = JSON.stringify(key);
  if (drawn.get(id) === k) return;
  drawn.set(id, k);
  byId(id).replaceChildren(...build());
}

// ---- forms (built once, values follow the storage) ------------------------------------------

const general = settingsForm('general', GENERAL_FIELDS, (path, value) => {
  if (path === 'autoPlaceOrder' && value === true) {
    return confirm(
      'QuickSnipe will click the final order button by itself when dry run is off.\n\n' +
        'It only does so if the cart holds exactly your item and the price is within your limit. ' +
        'Run a full site check and a dry run first.\n\nTurn it on?',
    );
  }
  return true;
});
byId('general-form').append(general.el);

const shopForms = SHOPS.map((a) => {
  const form = settingsForm(a.id, a.settings.fields);
  byId('shops').append(h('section', {}, h('h2', {}, a.displayName), form.el));
  return { a, form };
});

// ---- watch list -----------------------------------------------------------------------------

const editor = byId('editor') as HTMLDialogElement;
function openEditor(item?: WatchItem): void {
  editor.replaceChildren(
    h('h2', {}, item ? 'Edit product' : 'Add product'),
    itemForm({
      item,
      editUrl: true,
      save: async (input) => {
        await sendToBackground('items.save', { item: input });
        editor.close();
      },
      cancel: () => editor.close(),
    }),
  );
  editor.showModal();
}
byId('add-item').addEventListener('click', () => openEditor());

function itemRow(s: UiState, item: WatchItem): HTMLElement {
  const st = s.statuses[item.id];
  const { id, url, label, sizes, quantity, maxPrice, triggers } = item;
  return h(
    'div',
    { class: 'item' },
    h('div', { class: 'row spread' }, h('strong', {}, label), badge(statusBadge(st))),
    h(
      'div',
      { class: 'muted' },
      [
        `sizes ${sizes.join(' > ')}`,
        `${quantity}×`,
        maxPrice !== undefined && `max ${maxPrice}`,
        triggerText(item),
      ]
        .filter(Boolean)
        .join(' · '),
    ),
    st?.message && h('div', {}, st.message),
    h(
      'div',
      { class: 'row wrap' },
      action(item.enabled ? 'Switch off' : 'Switch on', () =>
        sendToBackground('items.save', {
          item: { id, url, label, sizes, quantity, maxPrice, triggers, enabled: !item.enabled },
        }),
      ),
      h('button', { type: 'button', onclick: () => openEditor(item) }, 'Edit'),
      action('Delete', async () => {
        if (confirm(`Delete "${label}" from the watch list?`)) {
          await sendToBackground('items.remove', { id });
        }
      }),
      h('a', { href: url, target: '_blank', rel: 'noreferrer' }, 'Open page'),
    ),
  );
}

// ---- site check -----------------------------------------------------------------------------

function reportView(r: HealthReport, change: UiState['health'][string]['change']): HTMLElement {
  const o = overallBadge(r.overall);
  return h(
    'details',
    { open: r.overall === 'fail' },
    h(
      'summary',
      {},
      h('strong', {}, r.level === 'quick' ? 'Quick check: ' : 'Full check: '),
      h('span', { class: o.tone }, o.label),
      ` ${new Date(r.startedAt).toLocaleString()} (selectors v${r.manifestVersion}, ${r.manifestStatus.toLowerCase()})`,
    ),
    action('Copy report', () => navigator.clipboard.writeText(reportToMarkdown(r, change))),
    h(
      'ul',
      { class: 'checks' },
      ...r.results.map((c) =>
        h(
          'li',
          {},
          h('span', { class: c.status }, c.status),
          h(
            'div',
            {},
            `${c.title}: ${c.message}`,
            c.found && c.status !== 'pass' && h('div', { class: 'muted' }, `found: ${c.found}`),
            c.selectorUsed &&
              c.status !== 'pass' &&
              h('div', { class: 'muted' }, `selector: ${c.selectorUsed}`),
            c.snippet &&
              h('details', {}, h('summary', {}, 'HTML around it'), h('pre', {}, c.snippet)),
          ),
        ),
      ),
    ),
  );
}

const FULL_CHECK_WARNING =
  'The full check uses your real account:\n\n' +
  '• it adds the reference product to your cart,\n' +
  '• walks through checkout (address, delivery, saved card),\n' +
  '• stops at the final button, which it never clicks, even with automatic ordering on,\n' +
  '• and removes the product from the cart again.\n\n' +
  "Don't use the shop in other tabs meanwhile. Start?";

function healthView(s: UiState, a: AnyShopAdapter): HTMLElement {
  const health = s.health[a.id];
  const ref = a.referenceProduct(shopSettingsOf(a, s.settings));
  const state = checkState(health, {
    referenceUrl: ref?.url ?? null,
    manifestVersion: a.selectors.version,
    everyHours: s.settings.general.healthCheckEveryHours,
    now: Date.now(),
  });
  const active = s.activeCheck?.shopId === a.id ? s.activeCheck : null;
  const view = healthBadge(health, state, !!active, Date.now());
  const run = (level: 'quick' | 'full') => () =>
    sendToBackground('health.run', { shopId: a.id, level });
  return h(
    'div',
    { class: 'item' },
    h('div', { class: 'row spread' }, h('strong', {}, a.displayName), badge(view)),
    active && h('p', {}, `Running the ${active.level} check: ${active.stage}…`),
    !ref &&
      h(
        'p',
        { class: 'warn' },
        `Set a reference product and size in the ${a.displayName} settings below. Until then items are armed without a check.`,
      ),
    health?.change &&
      h(
        'p',
        { class: health.change.kind === 'structure' ? 'warn' : 'muted' },
        `Noticed ${ago(health.change.at, Date.now())}: ${health.change.details}.`,
      ),
    ref &&
      !active &&
      h(
        'div',
        { class: 'row wrap' },
        action('Quick check', run('quick'), { class: 'primary' }),
        action('Full check…', async () => {
          if (confirm(FULL_CHECK_WARNING)) await run('full')();
        }),
      ),
    health?.quick && reportView(health.quick, health.change),
    health?.full && reportView(health.full, health.change),
  );
}

// ---- history --------------------------------------------------------------------------------

byId('log-tools').append(
  action('Copy debug log', async () => {
    const { entries } = await sendToBackground('logs.get', { limit: 300 });
    await navigator.clipboard.writeText(
      entries
        .map((e) =>
          [new Date(e.t).toISOString(), e.level, e.scope, e.msg, e.data && JSON.stringify(e.data)]
            .filter(Boolean)
            .join(' '),
        )
        .join('\n'),
    );
  }),
  h('span', { class: 'muted' }, 'Secrets are removed from the log before it is stored.'),
);

function runsView(s: UiState): Node[] {
  const labels = new Map(s.settings.watchList.map((i) => [i.id, i.label]));
  const runs = [...s.activeRuns, ...s.recentRuns];
  if (!runs.length) return [h('p', { class: 'muted' }, 'No purchase runs yet.')];
  return runs.map((r) => {
    const name =
      r.purpose === 'healthCheck' ? 'Site check' : (labels.get(r.itemId) ?? 'Deleted item');
    return h(
      'details',
      { class: 'item' },
      h(
        'summary',
        {},
        `${new Date(r.startedAt).toLocaleString()} · ${name} · ${r.state}`,
        r.stopReason && ` (${r.stopReason})`,
        r.failure && `: ${r.failure.reason}`,
      ),
      h(
        'pre',
        {},
        r.history
          .map((t) => `${new Date(t.at).toLocaleTimeString()}  ${t.from} → ${t.to}  ${t.event}`)
          .join('\n'),
      ),
    );
  });
}

// ---- render ---------------------------------------------------------------------------------

watchState((s) => {
  draw('mode', s.settings.general, () => [badge(modeBadge(s.settings.general))]);
  draw('warnings', s.warnings, () => s.warnings.map((w) => h('p', { class: 'warn' }, w)));
  general.update(s.settings.general);
  for (const { a, form } of shopForms) form.update(shopSettingsOf(a, s.settings));

  const list = s.settings.watchList;
  draw('items', [list, s.statuses], () =>
    list.length
      ? list.map((i) => itemRow(s, i))
      : [
          h(
            'p',
            { class: 'muted' },
            'Nothing here yet. The easiest way to add a product: open its page and click the QuickSnipe icon.',
          ),
        ],
  );
  draw('health', [s.health, s.activeCheck, s.settings.shops, s.settings.general], () =>
    SHOPS.map((a) => healthView(s, a)),
  );
  draw('vault-body', s.vault, () => vaultBody(s.vault));
  draw('runs', [s.activeRuns, s.recentRuns, list.map((i) => i.label)], () => runsView(s));
});
