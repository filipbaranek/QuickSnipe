import type { Logger } from '../core/log';
import {
  CONTENT_ALLOWED,
  type Envelope,
  type MessageType,
  type Request,
  type ResponseOf,
} from '../core/messages';

export type Handlers = {
  [K in MessageType]?: (
    req: Request<K>,
    sender: chrome.runtime.MessageSender,
  ) => Promise<ResponseOf<K>> | ResponseOf<K>;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/**
 * Registers the single runtime.onMessage listener. Must be called synchronously at service
 * worker start-up. Requests from content scripts (running inside shop pages) are limited to
 * CONTENT_ALLOWED; vault/settings messages are only accepted from the extension's own pages.
 */
export function installRouter(handlers: Handlers, log: Logger): void {
  const extensionOrigin = chrome.runtime.getURL('');

  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (!isRecord(msg) || typeof msg.type !== 'string') return false;
    const type = msg.type as MessageType;
    const handler = handlers[type] as
      ((req: unknown, s: chrome.runtime.MessageSender) => unknown) | undefined;
    if (!handler) return false;

    const fromExtensionPage = sender.url?.startsWith(extensionOrigin) ?? false;
    if (!fromExtensionPage && !CONTENT_ALLOWED.has(type)) {
      log.warn(`rejected "${type}" from ${sender.url ?? 'unknown sender'}`);
      sendResponse({ ok: false, error: 'forbidden' } satisfies Envelope<MessageType>);
      return false;
    }

    // Never log the payload: it may contain a password.
    log.debug(`message ${type}`);
    Promise.resolve()
      .then(() => handler(msg, sender))
      .then(
        (data) => sendResponse({ ok: true, data }),
        (e: unknown) => {
          const error = e instanceof Error ? e.message : String(e);
          log.error(`handler for ${type} failed`, { error });
          sendResponse({ ok: false, error });
        },
      );
    return true; // tells Chrome the response will be sent asynchronously
  });
}
