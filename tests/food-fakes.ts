// A fake fetch for the food clients: answers from a queue and records every request it was given.
import type { FetchFn } from '../src/food/nutrients';

export type Sent = {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  redirect: RequestInit['redirect'];
};

export type Reply = { status: number; json?: unknown; text?: string } | Error;

export function fakeFetch(...replies: Reply[]): { fetchFn: FetchFn; sent: Sent[] } {
  const sent: Sent[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: init?.body,
      redirect: init?.redirect,
    });
    const reply = replies.shift();
    if (!reply) throw new Error('fake fetch: no reply queued');
    if (reply instanceof Error) throw reply;
    const body = reply.text ?? JSON.stringify(reply.json);
    return new Response(body, { status: reply.status });
  }) as FetchFn;
  return { fetchFn, sent };
}

// Shapes copied from live replies on 2026-12-30, trimmed to the fields the clients read.
export const USDA_BRANDED = {
  fdcId: 2511625,
  description: 'OREO CEREAL, OREO',
  dataType: 'Branded',
  brandOwner: 'Post Consumer Brands, LLC',
  brandName: "OREO O'S",
  gtinUpc: '884912268396',
  servingSize: 30,
  servingSizeUnit: 'GRM',
  householdServingFullText: '1 cup',
  foodNutrients: [
    {
      nutrientId: 1003,
      nutrientName: 'Protein',
      nutrientNumber: '203',
      unitName: 'G',
      value: 3.33,
    },
    {
      nutrientId: 1004,
      nutrientName: 'Total lipid (fat)',
      nutrientNumber: '204',
      unitName: 'G',
      value: 5,
    },
    {
      nutrientId: 1005,
      nutrientName: 'Carbohydrate, by difference',
      nutrientNumber: '205',
      unitName: 'G',
      value: 83.3,
    },
    {
      nutrientId: 1008,
      nutrientName: 'Energy',
      nutrientNumber: '208',
      unitName: 'KCAL',
      value: 400,
    },
    {
      nutrientId: 2000,
      nutrientName: 'Total Sugars',
      nutrientNumber: '269',
      unitName: 'G',
      value: 43.3,
    },
    {
      nutrientId: 1079,
      nutrientName: 'Fiber, total dietary',
      nutrientNumber: '291',
      unitName: 'G',
      value: 3.3,
    },
    {
      nutrientId: 1093,
      nutrientName: 'Sodium, Na',
      nutrientNumber: '307',
      unitName: 'MG',
      value: 500,
    },
  ],
};

export const USDA_SR_LEGACY = {
  fdcId: 173944,
  description: 'Bananas, raw',
  dataType: 'SR Legacy',
  foodNutrients: [
    { nutrientNumber: '205', unitName: 'G', value: 22.8 },
    { nutrientNumber: '208', unitName: 'KCAL', value: 89 },
    { nutrientNumber: '203', unitName: 'G', value: 1.09 },
    { nutrientNumber: '204', unitName: 'G', value: 0.33 },
  ],
};

export const USDA_FOUNDATION = {
  fdcId: 1105314,
  description: 'Bananas, ripe and slightly ripe, raw',
  dataType: 'Foundation',
  foodNutrients: [
    { nutrientNumber: '957', unitName: 'KCAL', value: 97 },
    { nutrientNumber: '958', unitName: 'KCAL', value: 98 },
    { nutrientNumber: '269.3', unitName: 'G', value: 15.8 },
    { nutrientNumber: '203', unitName: 'G', value: 0.74 },
  ],
};

export const OFF_OREO = {
  code: '0044000032029',
  status: 1,
  product: {
    product_name: 'Oreo',
    brands: 'Nabisco, Oreo',
    serving_size: '3 cookies (34 g)',
    serving_quantity: '34',
    serving_quantity_unit: 'g',
    nutriments: {
      'energy-kcal_100g': 471,
      proteins_100g: 2.94,
      carbohydrates_100g: 73.53,
      fat_100g: 20.59,
      fiber_100g: 2.9,
      sugars_100g: 41.18,
      sodium_100g: 0.397,
    },
  },
};

export const OFF_COKE = {
  code: '5449000000996',
  status: 1,
  product: {
    product_name: 'Coca-Cola Original',
    brands: 'Coca-Cola',
    serving_size: '330 ml',
    serving_quantity: 330,
    serving_quantity_unit: 'ml',
    nutriments: { energy_100g: 180, sugars_100g: 10.6 },
  },
};

export const OFF_EMPTY = { code: '9780201379624', status: 1, product: {} };

export const OFF_NOT_FOUND = {
  code: '9318273645120',
  status: 0,
  status_verbose: 'product not found',
};

// A search hit as search.openfoodfacts.org returned it on 2026-12-31: brands come as taxonomy tags.
export const OFF_SEARCH_HIT = {
  code: '7622300336738',
  brands: ['xx:OREO'],
  product_quantity_unit: 'g',
  unique_scans_n: 298,
  serving_quantity: 11.0,
  serving_quantity_unit: 'g',
  serving_size: '11.0g',
  nutriments: {
    'energy-kcal_100g': 472.0,
    'energy-kj_100g': 1960.4,
    fat_100g: 19.0,
    carbohydrates_100g: 67.0,
    sugars_100g: 35.0,
    proteins_100g: 5.6,
    fiber_100g: 2.9,
    sodium_100g: 0.299,
  },
  product_name: 'OREO ORIGINAL',
  _score: null,
};

/** A search hit with the given code, name and scan count. */
export function offHit(
  code: string,
  name: string,
  scans: number | undefined
): Record<string, unknown> {
  const hit: Record<string, unknown> = { ...OFF_SEARCH_HIT, code, product_name: name };
  if (scans === undefined) delete hit.unique_scans_n;
  else hit.unique_scans_n = scans;
  return hit;
}
