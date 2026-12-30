// The food result both outside services map into, its schema, and the fetch helper both use.
import { z } from 'zod';

const amount = z.number().nullable();

export const NutrientsSchema = z.object({
  calories: amount,
  protein_g: amount,
  carbs_g: amount,
  fat_g: amount,
  fiber_g: amount,
  sugar_g: amount,
  sodium_mg: amount,
});

export type Nutrients = z.infer<typeof NutrientsSchema>;

/** Each nutrient's label and unit in a reply, in reply order. A new nutrient fails to compile until listed. */
export const NUTRIENT_LABELS: Record<keyof Nutrients, { label: string; unit: string }> = {
  calories: { label: '', unit: 'kcal' },
  protein_g: { label: 'protein', unit: 'g' },
  carbs_g: { label: 'carbs', unit: 'g' },
  fat_g: { label: 'fat', unit: 'g' },
  fiber_g: { label: 'fiber', unit: 'g' },
  sugar_g: { label: 'sugar', unit: 'g' },
  sodium_mg: { label: 'sodium', unit: 'mg' },
};

export const FoodSourceSchema = z.enum(['USDA FoodData Central', 'Open Food Facts']);
export type FoodSource = z.infer<typeof FoodSourceSchema>;

export const FoodResultSchema = z.object({
  name: z.string(),
  brand: z.string().optional(),
  source: FoodSourceSchema,
  /** The USDA fdcId or the Open Food Facts barcode, for the food log to point back to. */
  sourceId: z.string(),
  sourceUrl: z.string().optional(),
  per100g: NutrientsSchema,
  /** Present only when the serving is given in grams, so scaling from 100 g is exact; servingText is then always set. */
  perServing: NutrientsSchema.optional(),
  servingText: z.string().optional(),
});

export type FoodResult = z.infer<typeof FoodResultSchema>;

/** A food service did not answer usably: down, out of lookups, too slow, refused the key, or sent junk. */
export class FoodServiceUnavailable extends Error {
  readonly keyRefused: boolean;
  constructor(service: FoodSource, reason: string, keyRefused = false) {
    super(`${service}: ${reason}`);
    this.name = 'FoodServiceUnavailable';
    this.keyRefused = keyRefused;
  }
}

export type FetchFn = typeof fetch;

const TIMEOUT_MS = 8000;
// Crowd-entered text reaches the model, so each outside string is capped.
const MAX_TEXT = 200;

/** A number from a service field, or null when the field is missing or not a finite number. */
export function toNumber(value: unknown): number | null {
  // Only numbers and non-blank numeric strings: Number(' '), Number([]) and Number(false) are all 0.
  let n: number;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value);
  else return null;
  return Number.isFinite(n) ? n : null;
}

/** Trimmed outside text, at most 200 characters, or undefined when empty. */
export function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 3)}...` : text;
}

/** Two decimal places, the precision of every number in a reply. */
export function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Nutrients for `grams` of a food, from its per-100 g values. A missing value stays missing. */
export function scale(per100g: Nutrients, grams: number): Nutrients {
  const factor = grams / 100;
  const out = {} as Nutrients;
  for (const key of Object.keys(per100g) as (keyof Nutrients)[]) {
    const value = per100g[key];
    out[key] = value === null ? null : round(value * factor);
  }
  return out;
}

export function hasAnyNutrient(n: Nutrients): boolean {
  return Object.values(n).some((value) => value !== null);
}

/**
 * GET a JSON resource, without following redirects, so headers such as a key never reach another
 * host. A rejected fetch, a timeout, or a 2xx reply that is not JSON throws FoodServiceUnavailable.
 * A non-2xx reply comes back with its status, and body null when the body is not JSON, so each
 * client decides what that status means.
 */
export async function getJson(
  service: FoodSource,
  url: string,
  headers: Record<string, string>,
  fetchFn: FetchFn
): Promise<{ status: number; body: unknown }> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new FoodServiceUnavailable(
      service,
      error instanceof Error ? error.name : 'request failed'
    );
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    if (response.ok) throw new FoodServiceUnavailable(service, 'reply was not JSON');
  }
  return { status: response.status, body };
}
