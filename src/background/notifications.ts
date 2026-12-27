// Desktop notifications + alert sound. MV3 service workers can't play audio, so the sound is
// played by a hidden "offscreen document" (a tiny extension page Chrome keeps in the background).

import { log, redactor, settingsRepo } from './services';
import { focusTab } from './tabs';

export type NotifyKind = 'restock' | 'readyToPay' | 'success' | 'failure' | 'info';

export async function notify(
  kind: NotifyKind,
  title: string,
  message: string,
  opts: { tabId?: number | undefined } = {},
): Promise<void> {
  const n = (await settingsRepo.load()).settings.general.notifications;
  const enabled =
    kind === 'restock'
      ? n.restock
      : kind === 'failure'
        ? n.failure
        : kind === 'readyToPay' || kind === 'success'
          ? n.readyToPay
          : true;
  const text = redactor.text(message);
  log.info(`notify [${kind}] ${title}: ${text}${enabled ? '' : ' (muted in settings)'}`);
  if (!enabled) return;

  const id = `qs|${opts.tabId ?? ''}|${crypto.randomUUID()}`;
  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message: text,
      priority: 2,
      requireInteraction: kind === 'readyToPay' || kind === 'failure',
    });
  } catch (e) {
    log.warn('notification failed', e);
  }
  if (n.sound && kind !== 'info') await playSound(kind);
}

/** Clicking a notification brings its tab to the front. Registered in index.ts. */
export function onNotificationClicked(id: string): void {
  const tabId = Number(id.split('|')[1]);
  if (Number.isInteger(tabId) && tabId > 0) {
    focusTab(tabId).catch(() => undefined);
  }
  void chrome.notifications.clear(id);
}

async function playSound(kind: Exclude<NotifyKind, 'info'>): Promise<void> {
  try {
    if (!(await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
        justification: 'Play QuickSnipe alert sounds',
      });
    }
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'play', sound: kind });
  } catch (e) {
    log.warn('sound failed', e);
  }
}
