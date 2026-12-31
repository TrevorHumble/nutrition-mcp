// Open Food Facts: product by barcode, and name search sorted by how often people scan each product.
// Sends only the barcode or the words and a generic app name; no key.
import {
  cleanText,
  type FetchFn,
  type FoodResult,
  FoodServiceUnavailable,
  requestJson,
  hasAnyNutrient,
  type Nutrients,
  round,
  scale,
  searchWords,
  toNumber,
} from './nutrients';

const SERVICE = 'Open Food Facts' as const;
// Open Food Facts asks every app to name itself. The owner chose a generic name with no project, link or email.
export const OFF_USER_AGENT = 'food-lookup/1.0';
export const OFF_FIELDS =
  'code,product_name,brands,product_quantity_unit,serving_size,serving_quantity,serving_quantity_unit,nutriments';
const SEARCH_URL = 'https://search.openfoodfacts.org/search';
export const OFF_SEARCH_FIELDS = `${OFF_FIELDS},unique_scans_n`;
const SEARCH_PAGE_SIZE = '10';
// A product fewer than 5 people have scanned is usually a look-alike ("Raw Banana Granola").
const MIN_SCANS = 5;
const KJ_PER_KCAL = 4.184;

type OffProduct = {
  code?: unknown;
  product_name?: unknown;
  brands?: unknown;
  product_quantity_unit?: unknown;
  serving_size?: unknown;
  serving_quantity?: unknown;
  serving_quantity_unit?: unknown;
  unique_scans_n?: unknown;
  nutriments?: unknown;
};

function calories(n: Record<string, unknown>): number | null {
  const kcal = toNumber(n['energy-kcal_100g']);
  if (kcal !== null) return kcal;
  const kj = toNumber(n['energy_100g']);
  return kj === null ? null : round(kj / KJ_PER_KCAL);
}

function mapNutrients(raw: unknown): Nutrients {
  const n = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const sodiumGrams = toNumber(n['sodium_100g']);
  return {
    calories: calories(n),
    protein_g: toNumber(n['proteins_100g']),
    carbs_g: toNumber(n['carbohydrates_100g']),
    fat_g: toNumber(n['fat_100g']),
    fiber_g: toNumber(n['fiber_100g']),
    sugar_g: toNumber(n['sugars_100g']),
    sodium_mg: sodiumGrams === null ? null : round(sodiumGrams * 1000),
  };
}

/**
 * The barcode reply gives brands as text; the search reply as taxonomy tags such as "xx:OREO".
 * A tag is shown as entered; live, a few are lowercase ids ("hershey-s"), but most are names, and
 * "coca-cola" is both, so no id is rewritten. The tag "unknown" is no brand and is dropped.
 */
function brandsText(value: unknown): string | undefined {
  if (!Array.isArray(value)) return cleanText(value);
  const names = value
    .map((tag) => cleanText(tag)?.replace(/^[a-z]{2}:/, ''))
    .filter((name): name is string => !!name && name.toLowerCase() !== 'unknown');
  return cleanText(names.join(', '));
}

/** One Open Food Facts product as a result, or null when it has no name and no numbers. */
function mapOffProduct(code: string, product: OffProduct): FoodResult | null {
  const name = cleanText(product.product_name);
  const per100 = mapNutrients(product.nutriments);
  // A found code with no name and no numbers (an ISBN, for one) is no use as a food.
  if (!name && !hasAnyNutrient(per100)) return null;

  // Open Food Facts stores a drink's values per 100 ml under its _100g fields; its nutrition_data_per
  // field says 100g even for Coca-Cola, so the product's unit decides.
  const unitOf = (value: unknown) => (cleanText(value) ?? '').toLowerCase();
  const servingUnit = unitOf(product.serving_quantity_unit) || 'g';
  const isDrink = unitOf(product.product_quantity_unit) === 'ml' || servingUnit === 'ml';
  const per100Unit = isDrink ? 'ml' : 'g';

  const result: FoodResult = {
    name: name ?? 'Unnamed product',
    source: SERVICE,
    sourceId: code,
    sourceUrl: `https://world.openfoodfacts.org/product/${encodeURIComponent(code)}`,
    per100Unit,
    per100,
  };
  const brand = brandsText(product.brands);
  if (brand) result.brand = brand;
  const amount = toNumber(product.serving_quantity);
  const servingText = cleanText(product.serving_size);
  if (amount !== null && amount > 0 && servingUnit === per100Unit) {
    result.perServing = scale(per100, amount);
    result.servingText = servingText ?? `${amount} ${per100Unit}`;
  } else if (servingText) {
    result.servingText = servingText;
  }
  return result;
}

/** The product with this barcode, or null when Open Food Facts has no usable record of the barcode. */
export async function findOffByBarcode(
  code: string,
  fetchFn: FetchFn = fetch
): Promise<FoodResult | null> {
  const url = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(code)}?fields=${OFF_FIELDS}`;
  const { status, body } = await requestJson(
    SERVICE,
    url,
    { 'User-Agent': OFF_USER_AGENT },
    fetchFn
  );
  if (status === 404) return null;
  if (status < 200 || status >= 300) throw new FoodServiceUnavailable(SERVICE, `HTTP ${status}`);
  const reply = body as { status?: unknown; product?: OffProduct } | null;
  if (!reply || reply.status === 0 || !reply.product || typeof reply.product !== 'object') {
    return null;
  }
  return mapOffProduct(code, reply.product);
}

/**
 * Products matching the words from the 10 most-scanned, each scanned at least 5 times and with at
 * least one number. Results are worldwide: the search cannot filter by country.
 */
export async function searchOff(query: string, fetchFn: FetchFn = fetch): Promise<FoodResult[]> {
  const params = new URLSearchParams({
    q: searchWords(query),
    page_size: SEARCH_PAGE_SIZE,
    sort_by: '-unique_scans_n',
    langs: 'en',
    fields: OFF_SEARCH_FIELDS,
  });
  const { status, body } = await requestJson(
    SERVICE,
    `${SEARCH_URL}?${params.toString()}`,
    { 'User-Agent': OFF_USER_AGENT },
    fetchFn
  );
  if (status < 200 || status >= 300) throw new FoodServiceUnavailable(SERVICE, `HTTP ${status}`);
  const hits = (body as { hits?: unknown } | null)?.hits;
  const results: FoodResult[] = [];
  for (const hit of Array.isArray(hits) ? (hits as unknown[]) : []) {
    if (!hit || typeof hit !== 'object') continue;
    const product = hit as OffProduct;
    const code = cleanText(product.code);
    if (!code || !/^\d{1,14}$/.test(code)) continue;
    if ((toNumber(product.unique_scans_n) ?? 0) < MIN_SCANS) continue;
    const food = mapOffProduct(code, product);
    if (food && hasAnyNutrient(food.per100)) results.push(food);
  }
  return results;
}
