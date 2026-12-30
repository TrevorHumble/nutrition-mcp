// USDA FoodData Central: name search and barcode match. Sends only the words or barcode, and the key as a header.
import {
  cleanText,
  type FetchFn,
  type FoodResult,
  FoodServiceUnavailable,
  getJson,
  type Nutrients,
  scale,
  toNumber,
} from './nutrients';

const SERVICE = 'USDA FoodData Central' as const;
const SEARCH_URL = 'https://api.nal.usda.gov/fdc/v1/foods/search';
const ALL_TYPES = 'Foundation,SR Legacy,Survey (FNDDS),Branded';
const PAGE_SIZE = '5';

// Every field is read as unknown: a junk reply must map to missing values, never throw.
type UsdaNutrient = { nutrientNumber?: unknown; value?: unknown };
type UsdaFood = {
  fdcId?: unknown;
  description?: unknown;
  brandName?: unknown;
  brandOwner?: unknown;
  gtinUpc?: unknown;
  servingSize?: unknown;
  servingSizeUnit?: unknown;
  householdServingFullText?: unknown;
  foodNutrients?: unknown;
};

// Foundation records give energy as 958 or 957 (Atwater factors) and sugar as 269.3 in place of 208 and 269.
const NUTRIENT_NUMBERS: Record<keyof Nutrients, string[]> = {
  calories: ['208', '958', '957'],
  protein_g: ['203'],
  carbs_g: ['205'],
  fat_g: ['204'],
  fiber_g: ['291'],
  sugar_g: ['269', '269.3'],
  sodium_mg: ['307'],
};

const GRAM_UNITS = new Set(['G', 'GRM']);
const UNIT_LABELS: Record<string, string> = { G: 'g', GRM: 'g', ML: 'ml', MLT: 'ml', MG: 'mg' };

function searchUrl(params: Record<string, string>): string {
  const query = Object.entries(params)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  return `${SEARCH_URL}?${query}`;
}

function mapNutrients(list: unknown): Nutrients {
  const byNumber = new Map<string, number | null>();
  for (const item of Array.isArray(list) ? (list as (UsdaNutrient | null)[]) : []) {
    if (typeof item?.nutrientNumber === 'string') {
      byNumber.set(item.nutrientNumber, toNumber(item.value));
    }
  }
  const out = {} as Nutrients;
  for (const [key, numbers] of Object.entries(NUTRIENT_NUMBERS) as [keyof Nutrients, string[]][]) {
    out[key] = numbers.map((n) => byNumber.get(n) ?? null).find((v) => v !== null) ?? null;
  }
  return out;
}

/** One search item as a result, or null when the item has no usable fdcId to point back to. */
export function mapUsdaFood(food: UsdaFood | null): FoodResult | null {
  if (!food || typeof food !== 'object') return null;
  const id = toNumber(food.fdcId);
  if (id === null || !Number.isInteger(id) || id <= 0) return null;
  const per100g = mapNutrients(food.foodNutrients);
  const result: FoodResult = {
    name: cleanText(food.description) ?? 'Unnamed food',
    source: SERVICE,
    sourceId: String(id),
    sourceUrl: `https://fdc.nal.usda.gov/food-details/${id}/nutrients`,
    per100g,
  };
  const brand = cleanText(food.brandName) ?? cleanText(food.brandOwner);
  if (brand) result.brand = brand;
  const size = toNumber(food.servingSize);
  const unit = (cleanText(food.servingSizeUnit) ?? '').toUpperCase();
  if (size !== null && size > 0) {
    const sizeText = `${size} ${UNIT_LABELS[unit] ?? unit.toLowerCase()}`.trim();
    const household = cleanText(food.householdServingFullText);
    result.servingText = household ? `${household} (${sizeText})` : sizeText;
    if (GRAM_UNITS.has(unit)) result.perServing = scale(per100g, size);
  }
  return result;
}

async function search(
  params: Record<string, string>,
  key: string,
  fetchFn: FetchFn
): Promise<(UsdaFood | null)[]> {
  const { status, body } = await getJson(SERVICE, searchUrl(params), { 'X-Api-Key': key }, fetchFn);
  // api.data.gov answers 403 for a missing, wrong or revoked key.
  if (status === 401 || status === 403)
    throw new FoodServiceUnavailable(SERVICE, `HTTP ${status}`, true);
  if (status < 200 || status >= 300) throw new FoodServiceUnavailable(SERVICE, `HTTP ${status}`);
  const foods = (body as { foods?: unknown } | null)?.foods;
  return Array.isArray(foods) ? (foods as (UsdaFood | null)[]) : [];
}

/** Up to five foods matching the words, across plain, survey and branded foods. */
export async function searchUsda(
  query: string,
  key: string,
  fetchFn: FetchFn = fetch
): Promise<FoodResult[]> {
  const foods = await search({ query, dataType: ALL_TYPES, pageSize: PAGE_SIZE }, key, fetchFn);
  return foods.map(mapUsdaFood).filter((food) => food !== null);
}

function stripZeros(code: string): string {
  return code.replace(/^0+/, '');
}

/**
 * The branded product with this barcode, or null. USDA matches a barcode only in the form it
 * stored, usually the 12-digit UPC, so that form is tried first and then the code as given.
 */
export async function findUsdaByBarcode(
  code: string,
  key: string,
  fetchFn: FetchFn = fetch
): Promise<FoodResult | null> {
  const bare = stripZeros(code);
  const forms = [bare.padStart(12, '0')];
  if (code !== forms[0]) forms.push(code);
  for (const form of forms) {
    const foods = await search(
      { query: form, dataType: 'Branded', pageSize: PAGE_SIZE },
      key,
      fetchFn
    );
    const match = foods.find(
      (food) => typeof food?.gtinUpc === 'string' && stripZeros(food.gtinUpc) === bare
    );
    const food = mapUsdaFood(match ?? null);
    if (food) return food;
  }
  return null;
}
