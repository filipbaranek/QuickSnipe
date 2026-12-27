import { z } from 'zod';
import { DROP_LEAD_MIN_SEC, DROP_REFRESH_MIN_SEC, DROP_WINDOW_MAX_MIN } from '../drop';
import { POLL_MIN_SEC } from '../scheduler';

export const SETTINGS_VERSION = 1;

// ---- Triggers -------------------------------------------------------------------------------
// A discriminated union (like std::variant with a tag). New trigger kinds (e.g. timedDrop) are
// added here and in src/core/triggers/; the compiler then points at every switch to update.
export const TimedDropTriggerSchema = z.object({
  kind: z.literal('timedDrop'),
  /** Drop time as epoch ms (compared with your computer's clock). */
  at: z.int().positive(),
  /** Open the product page this long before the drop. */
  leadSec: z.int().min(DROP_LEAD_MIN_SEC).max(900).default(120),
  /** Reload interval after the drop time, until a wanted size is available. */
  refreshSec: z.int().min(DROP_REFRESH_MIN_SEC).max(60).default(5),
  /** Give up this long after the drop time. */
  windowMin: z.int().min(1).max(DROP_WINDOW_MAX_MIN).default(10),
});

export const TriggerConfigSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('restock') }),
  z.object({ kind: z.literal('onPageOpen') }),
  TimedDropTriggerSchema,
]);
export type TriggerConfig = z.infer<typeof TriggerConfigSchema>;
export type TriggerKind = TriggerConfig['kind'];
export type TimedDropTrigger = z.infer<typeof TimedDropTriggerSchema>;

// ---- Watch list -----------------------------------------------------------------------------
export const ProductRefSchema = z.object({
  productId: z.string().min(1),
  colorId: z.string().min(1).optional(),
});

export const WatchItemSchema = z.object({
  id: z.string().min(1),
  shopId: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
  product: ProductRefSchema,
  label: z.string().trim().min(1).max(200),
  /** [preferred, ...fallbacks] */
  sizes: z.array(z.string().trim().min(1)).min(1).max(10),
  quantity: z.int().min(1).max(10).default(1),
  maxPrice: z.number().positive().optional(),
  enabled: z.boolean().default(true),
  triggers: z
    .array(TriggerConfigSchema)
    .default([{ kind: 'restock' }])
    .refine((ts) => new Set(ts.map((t) => t.kind)).size === ts.length, 'duplicate trigger kind'),
  createdAt: z.int().nonnegative(),
});
export type WatchItem = z.infer<typeof WatchItemSchema>;

// ---- General --------------------------------------------------------------------------------
export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;

export const GeneralSettingsSchema = z.object({
  /** Go through the whole flow but never place an order. ON until you've tested. */
  dryRun: z.boolean().default(true),
  /** Click the final "Place order" button. OFF = stop there, highlight it and notify. */
  autoPlaceOrder: z.boolean().default(false),
  pollIntervalSec: z.int().min(POLL_MIN_SEC).max(3600).default(60),
  jitterPct: z.int().min(0).max(50).default(20),
  /** Periodic quick site check, 0 = off. */
  healthCheckEveryHours: z.int().min(0).max(168).default(24),
  /** Arm triggers only after a passing quick check (needs a reference product). */
  requireHealthCheck: z.boolean().default(true),
  /** Whole purchase run budget. */
  runTimeoutSec: z.int().min(60).max(900).default(240),
  /** Per-step wait budget (waiting for an element, a page load, …). */
  stepTimeoutSec: z.int().min(5).max(120).default(20),
  notifications: z
    .object({
      restock: z.boolean().default(true),
      readyToPay: z.boolean().default(true),
      failure: z.boolean().default(true),
      sound: z.boolean().default(true),
    })
    .prefault({}),
  logLevel: z.enum(LOG_LEVELS).default('info'),
});
export type GeneralSettings = z.infer<typeof GeneralSettingsSchema>;

// ---- Root -----------------------------------------------------------------------------------
export const SettingsSchema = z.object({
  version: z.literal(SETTINGS_VERSION),
  general: GeneralSettingsSchema,
  /** One section per shop, keyed by ShopId. Each adapter owns and validates its own section,
   *  so the core stores it as opaque data (see readShopSettings). */
  shops: z.record(z.string(), z.unknown()),
  watchList: z.array(WatchItemSchema),
});
export type Settings = z.infer<typeof SettingsSchema>;
