// What both outside services and the food log share: the food result and its schema, the nutrient
// reply line, the reply rounding and scaling, the search-word rule and the fetch helper.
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

export const NUTRIENT_KEYS = Object.keys(NUTRIENT_LABELS) as (keyof Nutrients)[];

/** The nutrients as one reply line, in reply order, with n/a for a missing value. */
export function nutrientLine(n: Nutrients): string {
  return NUTRIENT_KEYS.map((key) => {
    const { label, unit } = NUTRIENT_LABELS[key];
    const value = n[key] === null ? 'n/a' : `${n[key]} ${unit}`;
    return label ? `${label} ${value}` : value;
  }).join(', ');
}

// Stored as each food log line's source: never rename a source, or the log's older lines name a
// source that no longer exists.
export const FoodSourceSchema = z.enum(['USDA FoodData Central', 'Open Food Facts']);
export type FoodSource = z.infer<typeof FoodSourceSchema>;

export const FoodResultSchema = z.object({
  name: z.string(),
  brand: z.string().optional(),
  source: FoodSourceSchema,
  /** The USDA fdcId or the Open Food Facts barcode, for the food log to point back to. */
  sourceId: z.string(),
  sourceUrl: z.string().optional(),
  /** Whether per100 is per 100 g or, for a drink, per 100 ml. */
  per100Unit: z.enum(['g', 'ml']),
  per100: NutrientsSchema,
  /** Present only when the serving is given in per100Unit, so scaling is exact; servingText is then always set. */
  perServing: NutrientsSchema.optional(),
  servingText: z.string().optional(),
});

export type FoodResult = z.infer<typeof FoodResultSchema>;

/** A food service did not answer usably: down, out of lookups, too slow, refused the key, or sent junk. */
export class FoodServiceUnavailable extends Error {
  readonly service: FoodSource;
  readonly keyRefused: boolean;
  constructor(service: FoodSource, reason: string, keyRefused = false) {
    super(`${service}: ${reason}`);
    this.name = 'FoodServiceUnavailable';
    this.service = service;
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

/**
 * Outside text on one line, at most 200 characters, or undefined when empty. Anyone can edit an
 * Open Food Facts name, and a line break in one could print as a fake result or notice in the reply.
 */
export function cleanText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return undefined;
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 3)}...` : text;
}

/** Two decimal places, the precision of every number in a reply. */
export function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** A result with every number at reply precision, whichever service it came from. */
export function roundFood(food: FoodResult): FoodResult {
  const roundAll = (n: Nutrients): Nutrients =>
    Object.fromEntries(
      Object.entries(n).map(([key, value]) => [key, value === null ? null : round(value)])
    ) as Nutrients;
  const rounded: FoodResult = { ...food, per100: roundAll(food.per100) };
  if (food.perServing) rounded.perServing = roundAll(food.perServing);
  return rounded;
}

/**
 * The words with search syntax taken out, for both services. Both read Lucene syntax, and live,
 * uppercase AND, OR or NOT, a lone quote, apostrophe, bracket, hyphen, colon, slash, backslash or
 * < > each got HTTP 400 from at least one of them, which would read as the service being down.
 * So the words are lowercased, apostrophes are dropped ("hersheys" finds Hershey's) and every
 * other syntax character becomes a space ("coca cola" finds Coca-Cola). An empty result means
 * nothing searchable is left.
 */
export function searchWords(query: string): string {
  return query
    .toLowerCase()
    .replace(/['\u2018\u2019`]/g, '')
    .replace(/[+\-&|!(){}[\]^"\u201c\u201d~*?:\\/<>=]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Nutrients for `amount` g or ml of a food, from its per-100 values. A missing value stays missing. */
export function scale(per100: Nutrients, amount: number): Nutrients {
  const factor = amount / 100;
  const out = {} as Nutrients;
  for (const key of Object.keys(per100) as (keyof Nutrients)[]) {
    const value = per100[key];
    out[key] = value === null ? null : round(value * factor);
  }
  return out;
}

export function hasAnyNutrient(n: Nutrients): boolean {
  return Object.values(n).some((value) => value !== null);
}

/**
 * GET a JSON resource, or POST `jsonBody` as JSON, without following redirects, so headers such as a
 * key never reach another host. A rejected fetch, a timeout, or a 2xx reply that is not JSON throws FoodServiceUnavailable.
 * A non-2xx reply comes back with its status, and body null when the body is not JSON, so each
 * client decides what that status means.
 */
export async function requestJson(
  service: FoodSource,
  url: string,
  headers: Record<string, string>,
  fetchFn: FetchFn,
  jsonBody?: unknown
): Promise<{ status: number; body: unknown }> {
  let response: Response;
  const post = jsonBody !== undefined;
  try {
    response = await fetchFn(url, {
      method: post ? 'POST' : 'GET',
      headers: post ? { ...headers, 'Content-Type': 'application/json' } : headers,
      ...(post ? { body: JSON.stringify(jsonBody) } : {}),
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
