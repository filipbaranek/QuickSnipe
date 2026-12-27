// Settings fields as data: the options page renders forms from these descriptors, so a new shop
// (or a new general setting) needs no UI code. Paths are dot-separated ("delivery.method").

import type { FieldDescriptor } from '../adapter';
import { POLL_MIN_SEC } from '../scheduler';
import { LOG_LEVELS } from './schema';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (isRec(o) ? o[k] : undefined), obj);
}

/** Copy of `obj` with one field replaced; `undefined` removes it (→ the schema's default). */
export function setPath(obj: unknown, path: string, value: unknown): Rec {
  const [head = '', ...rest] = path.split('.');
  const copy: Rec = isRec(obj) ? { ...obj } : {};
  const next = rest.length ? setPath(copy[head], rest.join('.'), value) : value;
  if (next === undefined) delete copy[head];
  else copy[head] = next;
  return copy;
}

/** Form input (string, or boolean for checkboxes) → settings value. */
export function parseField(kind: FieldDescriptor['kind'], raw: string | boolean): unknown {
  if (typeof raw === 'boolean') return raw;
  const s = raw.trim();
  switch (kind) {
    case 'number':
      return s === '' ? undefined : Number(s.replace(',', '.'));
    case 'wordMap': {
      const out: Record<string, string[]> = {};
      for (const line of s.split('\n')) {
        const [, key, words] = /^\s*([\w-]+)\s*:(.*)$/.exec(line) ?? [];
        const list = (words ?? '').split(',').flatMap((w) => w.trim() || []);
        if (key && list.length) out[key] = list;
      }
      return out;
    }
    default:
      return s;
  }
}

/** Settings value → text for the form input. */
export function formatField(kind: FieldDescriptor['kind'], value: unknown): string {
  if (kind === 'wordMap' && isRec(value)) {
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : ''}`)
      .join('\n');
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export const GENERAL_FIELDS: readonly FieldDescriptor[] = [
  {
    path: 'dryRun',
    label: 'Dry run',
    kind: 'boolean',
    help: 'Goes through the whole flow, but never places an order. Keep it on until you have tested.',
  },
  {
    path: 'autoPlaceOrder',
    label: 'Place the order automatically',
    kind: 'boolean',
    help: 'Off: stop at the final button, highlight it and notify you. On: click it (only without dry run, and only if the cart holds exactly your item).',
  },
  {
    path: 'pollIntervalSec',
    label: 'Stock check interval (s)',
    kind: 'number',
    help: `At least ${POLL_MIN_SEC}. For an announced drop, use a timed drop instead of a short interval.`,
  },
  { path: 'jitterPct', label: 'Random variation (%)', kind: 'number', help: '0–50' },
  {
    path: 'requireHealthCheck',
    label: 'Arm only after a passing site check',
    kind: 'boolean',
    help: 'Needs a reference product in the shop settings.',
  },
  {
    path: 'healthCheckEveryHours',
    label: 'Repeat the site check every (h)',
    kind: 'number',
    help: '0 = never automatically.',
  },
  { path: 'notifications.restock', label: 'Notify: back in stock', kind: 'boolean' },
  { path: 'notifications.readyToPay', label: 'Notify: pay step, order placed', kind: 'boolean' },
  { path: 'notifications.failure', label: 'Notify: failures', kind: 'boolean' },
  { path: 'notifications.sound', label: 'Sound', kind: 'boolean' },
  { path: 'stepTimeoutSec', label: 'Wait per step (s)', kind: 'number', help: '5–120' },
  { path: 'runTimeoutSec', label: 'Time limit per purchase (s)', kind: 'number', help: '60–900' },
  {
    path: 'logLevel',
    label: 'Log level',
    kind: 'select',
    options: LOG_LEVELS.map((l) => ({ value: l, label: l })),
  },
];
