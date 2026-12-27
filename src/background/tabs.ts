import type { ContentEnvelope, ContentMessageMap, ContentMessageType } from '../core/messages';
import type { PageKind } from '../core/types';

/** The content script answered with an error (as opposed to the message not arriving). */
export class ContentError extends Error {}

export async function sendToTab<K extends ContentMessageType>(
  tabId: number,
  type: K,
  payload: ContentMessageMap[K]['req'],
): Promise<ContentMessageMap[K]['res']> {
  const env = await chrome.tabs.sendMessage<object, ContentEnvelope<K> | undefined>(tabId, {
    type,
    ...payload,
  });
  if (!env) throw new Error(`no response to ${type}`);
  if (!env.ok) throw new ContentError(env.error);
  return env.data;
}

export async function tabExists(tabId: number): Promise<boolean> {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

export async function closeTab(tabId: number): Promise<void> {
  try {
    await chrome.tabs.remove(tabId);
  } catch {
    // already closed
  }
}

export async function focusTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.update(tabId, { active: true });
  if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until the tab's content script answers (page loaded and adapter running). */
export async function waitForContent(tabId: number, timeoutMs: number): Promise<PageKind> {
  const end = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < end) {
    try {
      return (await sendToTab(tabId, 'content.detect', {})).kind;
    } catch (e) {
      if (!(await tabExists(tabId))) throw new Error('tab was closed', { cause: e });
      lastError = e instanceof Error ? e.message : String(e);
    }
    await sleep(500);
  }
  throw new Error(`page did not load in ${timeoutMs / 1000} s (${lastError})`);
}

/** URL equality ignoring the #fragment. */
export function sameUrl(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.split('#')[0] === b.split('#')[0];
}
