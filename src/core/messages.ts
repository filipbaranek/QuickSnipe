// Typed messages between extension parts (popup/options/content → background).
// MessageMap is the single "protocol definition": request and response type per message.
// Like declaring Qt signals once; the compiler then checks both sender and handler.

import type { Secrets } from '../crypto/vault';
import type { VaultError, VaultStatus } from '../storage/vault-service';
import type { CheckResult, HealthLevel, SiteFingerprint } from './health';
import type { LogEntry } from './log';
import type { StepCommand, StepResult } from './steps';
import type { CartLine, CartTarget, PageKind, ProductInfo, SizeOption } from './types';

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
  /** One settings field; scope is "general" or a shop id. */
  'settings.set': { req: { scope: string; path: string; value?: unknown }; res: Empty };
  'items.save': { req: { item: ItemInput }; res: { id: string } };
  'items.remove': { req: { id: string }; res: Empty };
  /** start = arm, stop = pause (also stops a running purchase), buyNow = run immediately. */
  'items.action': { req: { id: string; action: 'start' | 'stop' | 'buyNow' }; res: Empty };
  'runs.abort': { req: { runId: string }; res: Empty };
  /** Starts a site check; progress and result are in storage (health, health.active). */
  'health.run': { req: { shopId: string; level: HealthLevel }; res: { started: true } };
  // from content scripts:
  'page.ready': { req: { url: string; kind: PageKind }; res: { ack: true } };
  'vault.cvv': { req: { runId: string }; res: { cvv: string | null } };
  'page.fingerprint': { req: { shopId: string; fingerprint: SiteFingerprint }; res: { ack: true } };
}

/** Background → content script (chrome.tabs.sendMessage). */
export interface ContentMessageMap {
  'content.detect': { req: Empty; res: { url: string; kind: PageKind } };
  'content.step': { req: { runId: string; command: StepCommand }; res: StepResult };
  /** `timeoutMs` overrides the step timeout (drops need a quick answer). */
  'content.sizes': {
    req: { timeoutMs?: number | undefined };
    res: { info: ProductInfo; sizes: SizeOption[] };
  };
  /** Reload the page at this time (epoch ms). A new request replaces a pending one. */
  'content.reloadAt': { req: { at: number }; res: Empty };
  /** Site check of the current page. On product pages it opens the size selector. `size`: a size
   *  that should be available. */
  'content.check': {
    req: { size?: string | undefined };
    res: { kind: PageKind; results: CheckResult[]; fingerprint?: SiteFingerprint | undefined };
  };
  /** Reads the cart; with `remove`, removes that line first (if it's there). */
  'content.cart': {
    req: { remove?: CartTarget | undefined };
    res: { lines: CartLine[] | null };
  };
  'content.probe': { req: Empty; res: ProbeReport };
  'content.capture': { req: { mask?: boolean | undefined }; res: CaptureResult };
}
export type ContentMessageType = keyof ContentMessageMap;
export type ContentEnvelope<K extends ContentMessageType> =
  { ok: true; data: ContentMessageMap[K]['res'] } | { ok: false; error: string };

export interface ProbeEntry {
  key: string;
  description: string;
  optional: boolean;
  /** Index of the candidate selector that matched (-1 = none). */
  candidateIndex: number;
  selectorUsed?: string | undefined;
  count: number;
  visibleCount: number;
  sampleText?: string | undefined;
}
export interface ProbeReport {
  url: string;
  kind: PageKind;
  manifestVersion: number;
  entries: ProbeEntry[];
}
export interface CaptureResult {
  url: string;
  kind: PageKind;
  masked: boolean;
  bytes: number;
  html: string;
}

/** A watch item as entered in the UI (the background adds id, shop and product, and validates). */
export interface ItemInput {
  id?: string | undefined;
  url: string;
  label?: string | undefined;
  sizes: string[];
  quantity?: number | undefined;
  maxPrice?: number | undefined;
  enabled?: boolean | undefined;
  triggers?: unknown[] | undefined;
}

export type VaultReply = { ok: true; status: VaultStatus } | { ok: false; error: VaultError };

export type MessageType = keyof MessageMap;
export type Request<K extends MessageType> = { type: K } & MessageMap[K]['req'];
export type ResponseOf<K extends MessageType> = MessageMap[K]['res'];
export type Envelope<K extends MessageType> =
  { ok: true; data: ResponseOf<K> } | { ok: false; error: string };

/** Messages content scripts (running inside shop pages) may send. Everything else is only
 *  accepted from the extension's own pages (popup, options). */
export const CONTENT_ALLOWED: ReadonlySet<MessageType> = new Set<MessageType>([
  'ping',
  'page.ready',
  'vault.cvv',
  'page.fingerprint',
]);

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
