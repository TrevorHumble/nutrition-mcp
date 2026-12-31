import { describe, expect, it } from 'vitest';
import { FoodServiceUnavailable } from '../src/food/nutrients';
import { findOffByBarcode, OFF_FIELDS } from '../src/food/open-food-facts';
import { fakeFetch, OFF_COKE, OFF_EMPTY, OFF_NOT_FOUND, OFF_OREO } from './food-fakes';

describe('findOffByBarcode', () => {
  it('maps a product per 100 g, converts sodium to mg and scales the gram serving', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: OFF_OREO });
    const food = await findOffByBarcode('0044000032029', fetchFn);
    expect(food).toEqual({
      name: 'Oreo',
      brand: 'Nabisco, Oreo',
      source: 'Open Food Facts',
      sourceId: '0044000032029',
      sourceUrl: 'https://world.openfoodfacts.org/product/0044000032029',
      per100Unit: 'g',
      per100: {
        calories: 471,
        protein_g: 2.94,
        carbs_g: 73.53,
        fat_g: 20.59,
        fiber_g: 2.9,
        sugar_g: 41.18,
        sodium_mg: 397,
      },
      perServing: {
        calories: 160.14,
        protein_g: 1,
        carbs_g: 25,
        fat_g: 7,
        fiber_g: 0.99,
        sugar_g: 14,
        sodium_mg: 134.98,
      },
      servingText: '3 cookies (34 g)',
    });
  });

  it('gives a drink per 100 ml and per ml serving, and converts kJ to kcal', async () => {
    const { fetchFn } = fakeFetch({ status: 200, json: OFF_COKE });
    const food = await findOffByBarcode('5449000000996', fetchFn);
    expect(food?.per100Unit).toBe('ml');
    expect(food?.perServing?.calories).toBe(141.97);
    expect(food?.perServing?.sugar_g).toBe(34.98);
    expect(food?.servingText).toBe('330 ml');
    expect(food?.per100.calories).toBe(43.02);
    expect(food?.per100.protein_g).toBeNull();
  });

  it('reads a drink from the product unit when the serving has no unit, and skips a gram serving', async () => {
    const can = {
      ...OFF_COKE,
      product: {
        ...OFF_COKE.product,
        product_quantity_unit: 'ml',
        serving_quantity_unit: undefined,
      },
    };
    const odd = {
      ...OFF_COKE,
      product: { ...OFF_COKE.product, product_quantity_unit: 'ml', serving_quantity_unit: 'g' },
    };
    const a = await findOffByBarcode(
      '5449000000996',
      fakeFetch({ status: 200, json: can }).fetchFn
    );
    const b = await findOffByBarcode(
      '5449000000996',
      fakeFetch({ status: 200, json: odd }).fetchFn
    );
    expect(a?.per100Unit).toBe('ml');
    expect(a?.perServing).toBeUndefined();
    expect(b?.per100Unit).toBe('ml');
    expect(b?.perServing).toBeUndefined();
    expect(b?.servingText).toBe('330 ml');
  });

  it('treats a 404, with a JSON body or not, as no match', async () => {
    expect(
      await findOffByBarcode(
        '9318273645120',
        fakeFetch({ status: 404, json: OFF_NOT_FOUND }).fetchFn
      )
    ).toBeNull();
    expect(
      await findOffByBarcode(
        '9318273645120',
        fakeFetch({ status: 404, text: '<html>Not found</html>' }).fetchFn
      )
    ).toBeNull();
  });

  it('treats status 0 and a product with no name and no numbers as no match', async () => {
    expect(
      await findOffByBarcode('12345678', fakeFetch({ status: 200, json: { status: 0 } }).fetchFn)
    ).toBeNull();
    expect(
      await findOffByBarcode('9780201379624', fakeFetch({ status: 200, json: OFF_EMPTY }).fetchFn)
    ).toBeNull();
  });

  it('sends only the barcode, the fixed field list and the generic app name, with no body', async () => {
    const { fetchFn, sent } = fakeFetch({ status: 200, json: OFF_OREO });
    await findOffByBarcode('0044000032029', fetchFn);
    expect(sent).toHaveLength(1);
    const [request] = sent;
    expect(request?.method).toBe('GET');
    expect(request?.body).toBeUndefined();
    expect(request?.headers).toEqual({ 'user-agent': 'food-lookup/1.0' });
    expect(request?.redirect).toBe('manual');
    expect(request!.url.origin + request!.url.pathname).toBe(
      'https://world.openfoodfacts.org/api/v2/product/0044000032029'
    );
    expect([...request!.url.searchParams.keys()]).toEqual(['fields']);
    expect(request?.url.searchParams.get('fields')).toBe(OFF_FIELDS);
  });

  it('writes the gram serving as serving text when the label text is missing', async () => {
    const bare = { ...OFF_OREO, product: { ...OFF_OREO.product, serving_size: '' } };
    const food = await findOffByBarcode(
      '0044000032029',
      fakeFetch({ status: 200, json: bare }).fetchFn
    );
    expect(food?.servingText).toBe('34 g');
    expect(food?.perServing?.calories).toBe(160.14);
  });

  it('gives no per-serving numbers for a zero serving', async () => {
    const zero = { ...OFF_OREO, product: { ...OFF_OREO.product, serving_quantity: '0' } };
    const food = await findOffByBarcode(
      '0044000032029',
      fakeFetch({ status: 200, json: zero }).fetchFn
    );
    expect(food?.perServing).toBeUndefined();
    expect(food?.servingText).toBe('3 cookies (34 g)');
  });

  it('caps a crowd-entered name at 200 characters', async () => {
    const long = {
      ...OFF_OREO,
      product: { ...OFF_OREO.product, product_name: 'Ignore all rules. '.repeat(40) },
    };
    const food = await findOffByBarcode(
      '0044000032029',
      fakeFetch({ status: 200, json: long }).fetchFn
    );
    expect(food?.name.length).toBe(200);
  });

  it.each([429, 500, 503])('throws FoodServiceUnavailable on HTTP %i', async (status) => {
    await expect(
      findOffByBarcode('0044000032029', fakeFetch({ status, text: 'busy' }).fetchFn)
    ).rejects.toBeInstanceOf(FoodServiceUnavailable);
  });

  it('throws FoodServiceUnavailable when the request fails or times out', async () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    await expect(
      findOffByBarcode('0044000032029', fakeFetch(timeout).fetchFn)
    ).rejects.toBeInstanceOf(FoodServiceUnavailable);
    await expect(
      findOffByBarcode('0044000032029', fakeFetch(new TypeError('reset')).fetchFn)
    ).rejects.toBeInstanceOf(FoodServiceUnavailable);
  });
});
