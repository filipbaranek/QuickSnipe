// Typed messages between extension parts (popup/options/content → background).
// MessageMap is the single "protocol definition": request and response type per message.
// Like declaring Qt signals once; the compiler then checks both sender and handler.

import type { Secrets } from '../crypto/vault';
import type { VaultError, VaultStatus } from '../storage/vault-service';
import type { LogEntry } from './log';

type Empty = Record<string, never>;

export interface MessageMap {
  ping: { req: Empty; res: { at: number } };
  'vault.status': { req: Empty; res: { status: VaultStatus } };
  'vault.create': { req: { password: string; secrets: Secrets }; res: VaultReply };
  'vault.unlock': { req: { password: string }; res: VaultReply };
  'vault.update': {
    req: { password: string; secrets: Secrets; newPassword?: string | undefined };
    res: VaultReply;
  };
  'vault.lock': { req: Empty; res: { status: VaultStatus } };
  'vault.destroy': { req: Empty; res: { status: VaultStatus } };
  'logs.get': { req: { limit?: number | undefined }; res: { entries: LogEntry[] } };
}

export type VaultReply = { ok: true; status: VaultStatus } | { ok: false; error: VaultError };

export type MessageType = keyof MessageMap;
export type Request<K extends MessageType> = { type: K } & MessageMap[K]['req'];
export type ResponseOf<K extends MessageType> = MessageMap[K]['res'];
export type Envelope<K extends MessageType> =
  { ok: true; data: ResponseOf<K> } | { ok: false; error: string };

/** Messages content scripts (running inside shop pages) may send. Everything else is only
 *  accepted from the extension's own pages (popup, options). */
export const CONTENT_ALLOWED: ReadonlySet<MessageType> = new Set<MessageType>(['ping']);

export class MessageError extends Error {}

/** Sends a message to the background and unwraps the envelope. Throws MessageError on failure. */
export async function sendToBackground<K extends MessageType>(
  type: K,
  payload: MessageMap[K]['req'],
): Promise<ResponseOf<K>> {
  const env = await chrome.runtime.sendMessage<Request<K>, Envelope<K> | undefined>({
    type,
    ...payload,
  } as Request<K>);
  if (!env) throw new MessageError(`no response to ${type}`);
  if (!env.ok) throw new MessageError(env.error);
  return env.data;
}
