import { describe, expect, it } from 'vitest';
import { FoodServiceUnavailable, scale, toNumber } from '../src/food/nutrients';
import { findUsdaByBarcode, searchUsda } from '../src/food/usda';
import { fakeFetch, USDA_BRANDED, USDA_FOUNDATION, USDA_SR_LEGACY } from './food-fakes';

const KEY = 'k-123';

function expectOnlySearchParams(url: URL, fixed: Record<string, string>, free: string[]): void {
  expect(url.origin + url.pathname).toBe('https://api.nal.usda.gov/fdc/v1/foods/search');
  expect([...url.searchParams.keys()].sort()).toEqual([...Object.keys(fixed), ...free].sort());
  for (const [name, value] of Object.entries(fixed)) expect(url.searchParams.get(name)).toBe(value);
}

describe('searchUsda', () => {
  it('maps a branded food per 100 g and scales the gram serving', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [USDA_BRANDED] } });
    const [food] = await searchUsda('oreo', KEY, fetchFn);
    expect(food).toEqual({
      name: 'OREO CEREAL, OREO',
      brand: "OREO O'S",
      source: 'USDA FoodData Central',
      sourceId: '2511625',
      sourceUrl: 'https://fdc.nal.usda.gov/food-details/2511625/nutrients',
      per100g: {
        calories: 400,
        protein_g: 3.33,
        carbs_g: 83.3,
        fat_g: 5,
        fiber_g: 3.3,
        sugar_g: 43.3,
        sodium_mg: 500,
      },
      perServing: {
        calories: 120,
        protein_g: 1,
        carbs_g: 24.99,
        fat_g: 1.5,
        fiber_g: 0.99,
        sugar_g: 12.99,
        sodium_mg: 150,
      },
      servingText: '1 cup (30 g)',
    });
  });

  it('keeps a missing nutrient missing, never 0 (SR Legacy banana has no fiber, sugar or sodium here)', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [USDA_SR_LEGACY] } });
    const [food] = await searchUsda('raw banana', KEY, fetchFn);
    expect(food?.per100g).toEqual({
      calories: 89,
      protein_g: 1.09,
      carbs_g: 22.8,
      fat_g: 0.33,
      fiber_g: null,
      sugar_g: null,
      sodium_mg: null,
    });
    expect(food?.perServing).toBeUndefined();
  });

  it('reads Foundation energy from 958 and sugar from 269.3', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [USDA_FOUNDATION] } });
    const [food] = await searchUsda('banana', KEY, fetchFn);
    expect(food?.per100g.calories).toBe(98);
    expect(food?.per100g.sugar_g).toBe(15.8);
  });

  it('gives no per-serving numbers for a serving in mg or ml, but keeps the serving text', async () => {
    const wrongUnit = { ...USDA_BRANDED, servingSizeUnit: 'MG' };
    const drink = {
      ...USDA_BRANDED,
      servingSize: 240,
      servingSizeUnit: 'MLT',
      householdServingFullText: '1 cup',
    };
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [wrongUnit, drink] } });
    const [a, b] = await searchUsda('oreo', KEY, fetchFn);
    expect(a?.perServing).toBeUndefined();
    expect(b?.perServing).toBeUndefined();
    expect(b?.servingText).toBe('1 cup (240 ml)');
  });

  it('returns an empty list when nothing matches', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: { totalHits: 0, foods: [] } });
    expect(await searchUsda('zzzz', KEY, fetchFn)).toEqual([]);
  });

  it('sends only the words and the fixed search settings, the key as a header, no body, no redirects', async () => {
    const { fetchFn, sent } = fakeFetch({ status: 200, json: { foods: [] } });
    await searchUsda('ünïcode oreo & milk', KEY, fetchFn);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe('GET');
    expect(request?.headers).toEqual({ 'x-api-key': KEY });
    expect(request?.redirect).toBe('manual');
    expect(request?.body).toBeUndefined();
    expectOnlySearchParams(
      request!.url,
      { dataType: 'Foundation,SR Legacy,Survey (FNDDS),Branded', pageSize: '5' },
      ['query']
    );
    expect(request?.url.searchParams.get('query')).toBe('ünïcode oreo & milk');
  });

  it.each([429, 500, 503])('throws FoodServiceUnavailable on HTTP %i', async (status) => {
    const { fetchFn } = fakeFetch({ status, json: { error: { code: 'OVER_RATE_LIMIT' } } });
    await expect(searchUsda('oreo', KEY, fetchFn)).rejects.toBeInstanceOf(FoodServiceUnavailable);
  });

  it('throws FoodServiceUnavailable when the request itself fails or the reply is not JSON', async () => {
    await expect(
      searchUsda('oreo', KEY, fakeFetch(new TypeError('network down')).fetchFn)
    ).rejects.toBeInstanceOf(FoodServiceUnavailable);
    await expect(
      searchUsda('oreo', KEY, fakeFetch({ status: 200, text: '<html>' }).fetchFn)
    ).rejects.toBeInstanceOf(FoodServiceUnavailable);
  });

  it('flags a refused key (HTTP 401 or 403) apart from an outage', async () => {
    for (const status of [401, 403]) {
      const error = await searchUsda('oreo', KEY, fakeFetch({ status, json: {} }).fetchFn).catch(
        (e: unknown) => e
      );
      expect(error).toBeInstanceOf(FoodServiceUnavailable);
      expect((error as FoodServiceUnavailable).keyRefused).toBe(true);
    }
    const outage = await searchUsda(
      'oreo',
      KEY,
      fakeFetch({ status: 503, json: {} }).fetchFn
    ).catch((e: unknown) => e);
    expect((outage as FoodServiceUnavailable).keyRefused).toBe(false);
  });

  it('drops an item with no usable fdcId and caps long text at 200 characters', async () => {
    const noId = { ...USDA_BRANDED, fdcId: undefined };
    const long = { ...USDA_BRANDED, description: 'x'.repeat(500) };
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [noId, long] } });
    const foods = await searchUsda('oreo', KEY, fetchFn);
    expect(foods).toHaveLength(1);
    expect(foods[0]?.name).toHaveLength(200);
    expect(foods[0]?.name.endsWith('...')).toBe(true);
  });

  it('maps a junk reply to missing values, never a thrown error', async () => {
    const junk = [
      null,
      'text',
      { fdcId: 5, servingSizeUnit: 7, foodNutrients: [null, { nutrientNumber: 208 }] },
    ];
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: junk } });
    const foods = await searchUsda('oreo', KEY, fetchFn);
    expect(foods).toHaveLength(1);
    expect(foods[0]?.per100g.calories).toBeNull();
    const junkBarcode = fakeFetch({
      status: 200,
      json: { foods: [{ gtinUpc: 884912268396 }, null] },
    });
    expect(await findUsdaByBarcode('884912268396', KEY, junkBarcode.fetchFn)).toBeNull();
    expect(junkBarcode.sent).toHaveLength(1);
  });
});

describe('findUsdaByBarcode', () => {
  it('searches the 12-digit form first and matches the gtinUpc', async () => {
    const { fetchFn, sent } = fakeFetch({ status: 200, json: { foods: [USDA_BRANDED] } });
    const food = await findUsdaByBarcode('00884912268396', KEY, fetchFn);
    expect(food?.name).toBe('OREO CEREAL, OREO');
    expect(sent).toHaveLength(1);
    expectOnlySearchParams(
      sent[0]!.url,
      { dataType: 'Branded', pageSize: '5', query: '884912268396' },
      []
    );
  });

  it('tries the code as given when the 12-digit form finds nothing', async () => {
    const ean = { ...USDA_BRANDED, gtinUpc: '0044000032029' };
    const { fetchFn, sent } = fakeFetch(
      { status: 200, json: { foods: [] } },
      { status: 200, json: { foods: [ean] } }
    );
    const food = await findUsdaByBarcode('0044000032029', KEY, fetchFn);
    expect(food).not.toBeNull();
    expect(sent.map((s) => s.url.searchParams.get('query'))).toEqual([
      '044000032029',
      '0044000032029',
    ]);
  });

  it('ignores a search hit whose gtinUpc is a different code', async () => {
    const other = { ...USDA_BRANDED, gtinUpc: '111111111111' };
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [other] } });
    expect(await findUsdaByBarcode('884912268396', KEY, fetchFn)).toBeNull();
  });

  it('does not try a second form after the first search was unavailable', async () => {
    const { fetchFn, sent } = fakeFetch({ status: 503, json: {} });
    await expect(findUsdaByBarcode('0044000032029', KEY, fetchFn)).rejects.toBeInstanceOf(
      FoodServiceUnavailable
    );
    expect(sent).toHaveLength(1);
  });
});

describe('toNumber', () => {
  it('reads numbers and numeric strings, and nothing else', () => {
    expect(toNumber(3.5)).toBe(3.5);
    expect(toNumber('34')).toBe(34);
    for (const junk of [' ', '', [], false, true, null, undefined, 'abc', Number.NaN, {}]) {
      expect(toNumber(junk)).toBeNull();
    }
  });

  it('gives no per-serving numbers for a zero or negative serving, and drops fdcId true', async () => {
    const zero = { ...USDA_BRANDED, servingSize: 0 };
    const negative = { ...USDA_BRANDED, fdcId: 2, servingSize: -30 };
    const boolId = { ...USDA_BRANDED, fdcId: true };
    const { fetchFn } = fakeFetch({ status: 200, json: { foods: [zero, negative, boolId] } });
    const foods = await searchUsda('oreo', KEY, fetchFn);
    expect(foods).toHaveLength(2);
    expect(foods.every((food) => food.perServing === undefined)).toBe(true);
  });
});

describe('scale', () => {
  it('scales each value and leaves a missing one missing', () => {
    expect(
      scale(
        {
          calories: 200,
          protein_g: null,
          carbs_g: 10,
          fat_g: 0,
          fiber_g: null,
          sugar_g: 1,
          sodium_mg: 33.3,
        },
        50
      )
    ).toEqual({
      calories: 100,
      protein_g: null,
      carbs_g: 5,
      fat_g: 0,
      fiber_g: null,
      sugar_g: 0.5,
      sodium_mg: 16.65,
    });
  });
});
