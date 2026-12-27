// Unofficial stock source: Zara's product page returns JSON when requested with `ajax=true`.
// ⚠ UNVERIFIED guess of the response shape: everything is validated with zod and any mismatch
// returns an error, so the core falls back to reading the page. Off by default
// (Zara settings → "Use JSON stock endpoint"); turn on once the API check passes.

import { z } from 'zod';
import type { ApiError, StockApi } from '../../core/adapter';
import { err, ok, type Result } from '../../core/result';
import { summarizeZodError } from '../../core/settings/load';
import type { ProductRef, SizeOption } from '../../core/types';
import type { ZaraSettings } from './settings';

const AVAILABLE = new Set(['in_stock', 'low_on_stock']);

export const ZaraProductJsonSchema = z.looseObject({
  product: z.looseObject({
    id: z.number(),
    name: z.string(),
    detail: z.looseObject({
      colors: z
        .array(
          z.looseObject({
            id: z.string(),
            productId: z.number().optional(),
            name: z.string().optional(),
            sizes: z.array(z.looseObject({ name: z.string(), availability: z.string() })),
          }),
        )
        .min(1),
    }),
  }),
});
export type ZaraProductJson = z.infer<typeof ZaraProductJsonSchema>;

export function zaraApiUrl(productUrl: string, ref: ProductRef): string {
  const u = new URL(productUrl);
  u.search = '';
  if (ref.colorId) u.searchParams.set('v1', ref.colorId);
  u.searchParams.set('ajax', 'true');
  return u.href;
}

/** Validates a response body and extracts the sizes of the wanted colour. */
export function sizesFromJson(body: unknown, ref: ProductRef): Result<SizeOption[], ApiError> {
  const parsed = ZaraProductJsonSchema.safeParse(body);
  if (!parsed.success) return err({ kind: 'schema', message: summarizeZodError(parsed.error) });
  const colors = parsed.data.product.detail.colors;
  const color = ref.colorId
    ? colors.find((c) => String(c.productId) === ref.colorId || c.id === ref.colorId)
    : colors[0];
  if (!color) return err({ kind: 'schema', message: `colour ${ref.colorId} not in response` });
  return ok(
    color.sizes.map((s) => ({
      label: s.name,
      available: AVAILABLE.has(s.availability),
      lowStock: s.availability === 'low_on_stock',
    })),
  );
}

export function createZaraStockApi(
  fetchFn: typeof fetch = (...a) => fetch(...a),
): StockApi<ZaraSettings> {
  return {
    async fetchStock({ url, ref }) {
      let res: Response;
      try {
        res = await fetchFn(zaraApiUrl(url, ref), {
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
      } catch (e) {
        return err({ kind: 'network', message: e instanceof Error ? e.message : String(e) });
      }
      if (!res.ok) return err({ kind: 'http', status: res.status });
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        return err({ kind: 'schema', message: 'response is not JSON' });
      }
      return sizesFromJson(body, ref);
    },
  };
}
