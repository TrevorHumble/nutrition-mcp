// Open Food Facts: product by barcode. Sends only the barcode and a generic app name; no key.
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
  toNumber,
} from './nutrients';

const SERVICE = 'Open Food Facts' as const;
// Open Food Facts asks every app to name itself. The owner chose a generic name with no project, link or email.
export const OFF_USER_AGENT = 'food-lookup/1.0';
export const OFF_FIELDS =
  'code,product_name,brands,product_quantity_unit,serving_size,serving_quantity,serving_quantity_unit,nutriments';
const KJ_PER_KCAL = 4.184;

type OffProduct = {
  product_name?: unknown;
  brands?: unknown;
  product_quantity_unit?: unknown;
  serving_size?: unknown;
  serving_quantity?: unknown;
  serving_quantity_unit?: unknown;
  nutriments?: Record<string, unknown>;
};

function calories(n: Record<string, unknown>): number | null {
  const kcal = toNumber(n['energy-kcal_100g']);
  if (kcal !== null) return kcal;
  const kj = toNumber(n['energy_100g']);
  return kj === null ? null : round(kj / KJ_PER_KCAL);
}

function mapNutrients(n: Record<string, unknown>): Nutrients {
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
  if (!reply || reply.status === 0 || !reply.product) return null;

  const product = reply.product;
  const name = cleanText(product.product_name);
  const per100 = mapNutrients(product.nutriments ?? {});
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
  const brand = cleanText(product.brands);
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
