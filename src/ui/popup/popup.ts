import type { ContentEnvelope } from '../../core/messages';
import { sendToBackground } from '../../core/messages';
import { checkState } from '../../core/health';
import type { WatchItem } from '../../core/settings/schema';
import { matchesItem } from '../../core/items';
import { findAdapter, SHOPS, shopSettingsOf } from '../../shops/registry';
import { action, byId, h } from '../shared/dom';
import { itemForm } from '../shared/item-form';
import { watchState, type UiState } from '../shared/state';
import {
  canStop,
  healthBadge,
  modeBadge,
  statusBadge,
  triggerText,
  until,
  type Badge,
} from '../shared/view';

const badge = (b: Badge) => h('span', { class: `badge ${b.tone}` }, b.label);

byId('version').textContent = `v${chrome.runtime.getManifest().version}`;
byId('open-options').addEventListener('click', () => void chrome.runtime.openOptionsPage());

/** Redraws a section only if its content changed, so a button isn't replaced mid-click. */
const drawn = new Map<string, string>();
function draw(id: string, key: unknown, build: () => (Node | string)[]): void {
  const k = JSON.stringify(key);
  if (drawn.get(id) === k) return;
  drawn.set(id, k);
  byId(id).replaceChildren(...build());
}

// ---- watch list -----------------------------------------------------------------------------

function itemRow(s: UiState, item: WatchItem): HTMLElement {
  const st = s.statuses[item.id];
  const run = s.activeRuns.find((r) => r.itemId === item.id);
  const act = (a: 'start' | 'stop' | 'buyNow') => () =>
    sendToBackground('items.action', { id: item.id, action: a });
  const tabId = run?.tabId ?? s.drops[item.id]?.tabId;
  return h(
    'div',
    { class: 'item' },
    h(
      'div',
      { class: 'row spread' },
      h('strong', { title: item.label }, item.label),
      badge(statusBadge(st)),
    ),
    h('div', { class: 'muted' }, `${item.sizes.join(' > ')} · ${triggerText(item)}`),
    run && h('div', {}, `Step: ${run.state}${run.stopReason ? ` (${run.stopReason})` : ''}`),
    // For a scheduled drop the countdown below says it better.
    st?.message && st.status !== 'SCHEDULED' && h('div', { class: 'muted' }, st.message),
    st?.nextDueAt !== undefined &&
      h(
        'div',
        { class: 'muted' },
        st.status === 'SCHEDULED' ? 'Page opens ' : 'Next check ',
        h('span', { 'data-until': st.nextDueAt }, until(st.nextDueAt, Date.now())),
      ),
    h(
      'div',
      { class: 'row wrap' },
      !item.enabled
        ? h('span', { class: 'muted' }, 'Switched off in the options.')
        : canStop(st) || run
          ? action('Stop', act('stop'))
          : action('Start', act('start'), { class: 'primary' }),
      item.enabled && !run && action('Buy now', act('buyNow')),
      tabId !== undefined &&
        action('Show tab', async () => {
          const tab = await chrome.tabs.update(tabId, { active: true });
          if (tab) await chrome.windows.update(tab.windowId, { focused: true });
        }),
    ),
  );
}

// ---- vault ----------------------------------------------------------------------------------

function vaultSection(s: UiState): (Node | string)[] {
  if (s.vault === 'unlocked') {
    return [
      h(
        'div',
        { class: 'row spread' },
        h('span', {}, 'CVV is unlocked for this browser session.'),
        action('Lock', () => sendToBackground('vault.lock', {})),
      ),
    ];
  }
  const pw = h('input', {
    type: 'password',
    placeholder: 'Master password',
    'aria-label': 'Master password',
    autocomplete: 'off',
  });
  const unlock = action('Unlock CVV', async () => {
    const password = pw.value;
    pw.value = '';
    const r = await sendToBackground('vault.unlock', { password });
    if (!r.ok) throw new Error(r.error === 'wrongPassword' ? 'Wrong password' : r.error);
  });
  pw.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') unlock.querySelector('button')?.click();
  });
  return [h('div', { class: 'row' }, pw, unlock)];
}

// ---- add current product --------------------------------------------------------------------

async function currentTab(): Promise<chrome.tabs.Tab | undefined> {
  // ?tab=<id> is used by the smoke test, where the popup is opened as a normal tab.
  const forced = new URLSearchParams(location.search).get('tab');
  if (forced) return chrome.tabs.get(Number(forced));
  return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
}

let addOpen = false;
async function drawAdd(s: UiState): Promise<void> {
  if (addOpen) return; // keep what you're typing
  const box = byId('add');
  const tab = await currentTab();
  // tab.url is only visible for supported shops (host permissions), which is all we need.
  const adapter = tab?.url ? findAdapter(tab.url) : undefined;
  const ref = tab?.url ? adapter?.parseProductRef(new URL(tab.url)) : undefined;
  if (!tab?.url || tab.id === undefined || !adapter || !ref) {
    const shops = SHOPS.map((a) => a.displayName).join(', ');
    draw('add', 'none', () => [
      h('p', { class: 'muted' }, `Open a product page (${shops}) to add it to the watch list.`),
    ]);
    return;
  }
  const { url, id: tabId } = tab;
  const known = s.settings.watchList.some((i) => matchesItem(ref, i));
  draw('add', [url, known], () => [
    action(known ? 'Add this product again' : 'Add this product', async () => {
      const env = await chrome.tabs
        .sendMessage<object, ContentEnvelope<'content.sizes'> | undefined>(tabId, {
          type: 'content.sizes',
          timeoutMs: 6000,
        })
        .catch(() => undefined); // e.g. the page was open before the extension was (re)loaded
      const data = env?.ok ? env.data : undefined;
      const close = () => {
        addOpen = false;
        drawn.delete('add');
        void drawAdd(s);
      };
      addOpen = true;
      box.replaceChildren(
        h('h3', {}, 'Add to the watch list'),
        ...(data
          ? []
          : [
              h(
                'p',
                { class: 'warn' },
                'The sizes could not be read from the page. Type them exactly as the shop shows them, or reload the page and try again.',
              ),
            ]),
        itemForm({
          url,
          label: data?.info.name ?? adapter.labelFromUrl(new URL(url)),
          sizes: data?.sizes,
          pricePlaceholder: data?.info.price
            ? `now ${data.info.price.amount} ${data.info.price.currency}`
            : undefined,
          save: async (item) => {
            await sendToBackground('items.save', { item });
            close();
          },
          cancel: close,
        }),
      );
    }),
  ]);
}

// ---- render ---------------------------------------------------------------------------------

watchState((s) => {
  const now = Date.now();
  draw('mode', s.settings.general, () => [badge(modeBadge(s.settings.general))]);

  byId('vault').hidden = s.vault === 'empty';
  draw('vault', s.vault, () => vaultSection(s));

  const list = s.settings.watchList;
  draw('items', [list, s.statuses, s.activeRuns, s.drops], () =>
    list.length
      ? list.map((i) => itemRow(s, i))
      : [h('p', { class: 'muted' }, 'The watch list is empty.')],
  );

  const checks = SHOPS.map((a) => {
    const shop = shopSettingsOf(a, s.settings);
    const state = checkState(s.health[a.id], {
      referenceUrl: a.referenceProduct(shop)?.url ?? null,
      manifestVersion: a.selectors.version,
      everyHours: s.settings.general.healthCheckEveryHours,
      now,
    });
    const running = s.activeCheck?.shopId === a.id;
    return { a, state, running, view: healthBadge(s.health[a.id], state, running, now) };
  });
  draw(
    'health',
    checks.map((c) => [c.a.id, c.state, c.view]),
    () =>
      checks.map(({ a, state, running, view }) =>
        h(
          'div',
          { class: 'row spread' },
          h(
            'span',
            {},
            `${a.displayName} site check: `,
            h('span', { class: view.tone }, view.label),
          ),
          !running &&
            state !== 'unchecked' &&
            action('Check site', () =>
              sendToBackground('health.run', { shopId: a.id, level: 'quick' }),
            ),
        ),
      ),
  );
  void drawAdd(s);
});

setInterval(() => {
  for (const el of document.querySelectorAll<HTMLElement>('[data-until]')) {
    el.textContent = until(Number(el.dataset.until), Date.now());
  }
}, 1000);
