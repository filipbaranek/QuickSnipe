// Short-lived background tabs for reading shop pages (site checks). Registered as probe tabs
// before the page loads, so they never fire the "on page open" trigger; always closed again.

import type { PageKind } from '../core/types';
import { probes } from './services';
import { closeTab, waitForContent } from './tabs';

const LOAD_TIMEOUT_MS = 30_000;

export async function withProbeTab<T>(
  url: string,
  fn: (tabId: number, kind: PageKind) => Promise<T>,
): Promise<T> {
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  if (tab.id === undefined) throw new Error('could not open a tab');
  const tabId = tab.id;
  await probes.add(tabId);
  try {
    await chrome.tabs.update(tabId, { url });
    return await fn(tabId, await waitForContent(tabId, LOAD_TIMEOUT_MS));
  } finally {
    await probes.remove(tabId);
    await closeTab(tabId);
  }
}
