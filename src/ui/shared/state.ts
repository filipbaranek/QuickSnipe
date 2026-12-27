// What the UI shows, read straight from storage. Changes arrive via storage.onChanged (like a
// model's dataChanged signal), so popup and options page always follow the background.

import type { DropSession } from '../../core/drop';
import type { Run } from '../../core/fsm';
import type { ShopHealth } from '../../core/health';
import type { ItemStatus } from '../../core/items';
import { sendToBackground } from '../../core/messages';
import { normalizeSettings } from '../../core/settings/load';
import type { Settings } from '../../core/settings/schema';
import type { ActiveCheck } from '../../storage/health-repo';
import { KEYS } from '../../storage/keys';
import type { VaultStatus } from '../../storage/vault-service';

export interface UiState {
  settings: Settings;
  warnings: string[];
  statuses: Record<string, ItemStatus>;
  activeRuns: Run[];
  recentRuns: Run[];
  drops: Record<string, DropSession>;
  health: Record<string, ShopHealth>;
  activeCheck: ActiveCheck | null;
  vault: VaultStatus;
}

export async function loadState(): Promise<UiState> {
  const [l, s, vault] = await Promise.all([
    chrome.storage.local.get([
      KEYS.settings,
      KEYS.itemStatus,
      KEYS.recentRuns,
      KEYS.health,
      KEYS.healthActive,
    ]),
    // Only these keys: the UI never reads the decrypted vault.
    chrome.storage.session.get([KEYS.activeRuns, KEYS.drops]),
    sendToBackground('vault.status', {}),
  ]);
  const { settings, warnings } = normalizeSettings(l[KEYS.settings]);
  return {
    settings,
    warnings,
    statuses: (l[KEYS.itemStatus] ?? {}) as UiState['statuses'],
    recentRuns: (l[KEYS.recentRuns] ?? []) as Run[],
    health: (l[KEYS.health] ?? {}) as UiState['health'],
    activeCheck: (l[KEYS.healthActive] ?? null) as ActiveCheck | null,
    activeRuns: Object.values((s[KEYS.activeRuns] ?? {}) as Record<string, Run>),
    drops: (s[KEYS.drops] ?? {}) as UiState['drops'],
    vault: vault.status,
  };
}

/** Calls render now and after every change (bursts are merged). */
export function watchState(render: (s: UiState) => void): void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = () => {
    loadState().then(render, (e: unknown) => console.error('[QuickSnipe] UI refresh failed', e));
  };
  chrome.storage.onChanged.addListener(() => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 80);
  });
  refresh();
}
