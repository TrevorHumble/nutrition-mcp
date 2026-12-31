// The food tools, reached the way an MCP client reaches them, with the outside services faked.
import { createExecutionContext, env } from 'cloudflare:test';
import { createMcpHandler } from 'agents/mcp/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FetchFn } from '../src/food/nutrients';
import {
  KEY_REFUSED_NOTICE,
  KEY_REFUSED_TEXT,
  alternate,
  NO_MATCH_HINT,
  SEARCH_HINT,
  searchFoods,
  UNAVAILABLE_TEXT,
} from '../src/food/tools';
import * as usda from '../src/food/usda';
import { createServer } from '../src/server';
import {
  OFF_COKE,
  OFF_NOT_FOUND,
  OFF_OREO,
  OFF_SEARCH_HIT,
  USDA_BRANDED,
  USDA_SR_LEGACY,
} from './food-fakes';

const handler = createMcpHandler(createServer);

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: { results: { source: string; name: string }[] };
  isError?: boolean;
};

async function rpc(method: string, params: unknown, id: number): Promise<Record<string, unknown>> {
  const response = await handler(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Host: 'localhost',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }),
    env,
    createExecutionContext()
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const json = text.startsWith('{') ? text : (text.match(/^data: (.*)$/m)?.[1] ?? '');
  return JSON.parse(json) as Record<string, unknown>;
}

async function call(name: string, args: Record<string, unknown>): Promise<CallResult> {
  const reply = await rpc('tools/call', { name, arguments: args }, 2);
  return reply.result as CallResult;
}

// Answers by host, in order, and records each host asked for.
function stubServices(byHost: Record<string, (Response | Error)[]>): string[] {
  const asked: string[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    asked.push(url.host);
    const next = byHost[url.host]?.shift();
    if (!next) throw new Error(`unexpected request to ${url.host}`);
    if (next instanceof Error) throw next;
    return next;
  });
  return asked;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const USDA = 'api.nal.usda.gov';
const OFF = 'world.openfoodfacts.org';
const OFF_SEARCH = 'search.openfoodfacts.org';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('alternate', () => {
  it('takes the lists in turn, then the rest of the longer one', () => {
    expect(alternate(['1', '2', '3'], ['a'])).toEqual(['1', 'a', '2', '3']);
    expect(alternate([], ['a', 'b'])).toEqual(['a', 'b']);
    expect(alternate(['1'], [])).toEqual(['1']);
  });
});

describe('search_foods', () => {
  const offHits = (...hits: unknown[]) => json(200, { hits });

  it('alternates USDA and Open Food Facts, USDA first, with sources, numbers and the hint line', async () => {
    stubServices({
      [USDA]: [json(200, { foods: [USDA_BRANDED, USDA_SR_LEGACY] })],
      [OFF_SEARCH]: [offHits(OFF_SEARCH_HIT)],
    });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.results.map((food) => food.source)).toEqual([
      'USDA FoodData Central',
      'Open Food Facts',
      'USDA FoodData Central',
    ]);
    const text = result.content[0]!.text;
    expect(text).toContain("1. OREO CEREAL, OREO (OREO O'S), USDA FoodData Central");
    expect(text).toContain(
      'Per 100 g: 400 kcal, protein 3.33 g, carbs 83.3 g, fat 5 g, fiber 3.3 g, sugar 43.3 g, sodium 500 mg'
    );
    expect(text).toContain('Per serving (1 cup (30 g)): 120 kcal');
    expect(text).toContain('3. Bananas, raw, USDA FoodData Central');
    expect(text).toContain('fiber n/a');
    expect(text).toContain('2. OREO ORIGINAL (OREO), Open Food Facts');
    expect(text).toContain('Per serving (11.0g): 51.92 kcal');
    expect(text).toContain('https://world.openfoodfacts.org/product/7622300336738');
    expect(text.endsWith(`\n\n${SEARCH_HINT}`)).toBe(true);
  });

  it('asks neither service when the words are only search syntax', async () => {
    const asked = stubServices({});
    const result = await call('search_foods', { query: '???' });
    expect(result.isError).toBeFalsy();
    expect(asked).toEqual([]);
    expect(result.content[0]!.text).toBe(`No match for "???". ${NO_MATCH_HINT}`);
  });

  it('keeps Open Food Facts to its 5 most-scanned', async () => {
    const hits = ['1', '2', '3', '4', '5', '6'].map((code) => ({
      ...OFF_SEARCH_HIT,
      code,
      product_name: `P${code}`,
    }));
    stubServices({ [USDA]: [json(200, { foods: [] })], [OFF_SEARCH]: [offHits(...hits)] });
    const result = await call('search_foods', { query: 'p' });
    expect(result.structuredContent?.results.map((food) => food.name)).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'P5',
    ]);
  });

  it('rounds long decimals a product stores', async () => {
    const hit = {
      ...OFF_SEARCH_HIT,
      nutriments: { 'energy-kcal_100g': 522.80701754386, fat_100g: 34.9122807017544 },
    };
    stubServices({ [USDA]: [json(200, { foods: [] })], [OFF_SEARCH]: [offHits(hit)] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.content[0]!.text).toContain('Per 100 g: 522.81 kcal');
    expect(result.content[0]!.text).toContain('fat 34.91 g');
  });

  it('keeps USDA to its top 5', async () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => ({
      ...USDA_SR_LEGACY,
      fdcId: n,
      description: `Food ${n}`,
    }));
    stubServices({ [USDA]: [json(200, { foods: six })], [OFF_SEARCH]: [offHits()] });
    const result = await call('search_foods', { query: 'food' });
    expect(result.structuredContent?.results.map((food) => food.name)).toEqual([
      'Food 1',
      'Food 2',
      'Food 3',
      'Food 4',
      'Food 5',
    ]);
  });

  it('says no match, with the hint line, when both services find nothing', async () => {
    stubServices({ [USDA]: [json(200, { foods: [] })], [OFF_SEARCH]: [offHits()] });
    const result = await call('search_foods', { query: 'zzzz' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toBe(`No match for "zzzz". ${NO_MATCH_HINT}`);
  });

  it('shows Open Food Facts results and says USDA was unavailable when USDA is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(429, {})], [OFF_SEARCH]: [offHits(OFF_SEARCH_HIT)] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain(
      `USDA FoodData Central was unavailable, so only Open Food Facts results are shown.\n\n${SEARCH_HINT}`
    );
  });

  it('shows USDA results and says Open Food Facts was unavailable when it is down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({
      [USDA]: [json(200, { foods: [USDA_SR_LEGACY] })],
      [OFF_SEARCH]: [new TypeError('down')],
    });
    const result = await call('search_foods', { query: 'raw banana' });
    expect(result.structuredContent?.results).toHaveLength(1);
    expect(result.content[0]!.text).toContain(
      'Open Food Facts was unavailable, so only USDA FoodData Central results are shown.'
    );
  });

  it('names the refused USDA key above Open Food Facts results', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(403, {})], [OFF_SEARCH]: [offHits(OFF_SEARCH_HIT)] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain(`${KEY_REFUSED_NOTICE}\n\n${SEARCH_HINT}`);
    expect(errors).toHaveBeenCalledWith('food lookup: USDA FoodData Central: HTTP 403');
    expect(String(errors.mock.calls)).not.toContain('test-usda-key');
  });

  it('says the key was refused when USDA refuses it and Open Food Facts has no match', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(403, {})], [OFF_SEARCH]: [offHits()] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(KEY_REFUSED_TEXT);
  });

  it('says the lookup is unavailable when one service is down and the other has no match', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(200, { foods: [] })], [OFF_SEARCH]: [json(503, {})] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(UNAVAILABLE_TEXT);
    expect(result.structuredContent).toBeUndefined();
  });

  it('says the lookup is unavailable when both services are down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(500, {})], [OFF_SEARCH]: [json(500, {})] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(UNAVAILABLE_TEXT);
  });

  it('refuses a query over 100 characters', async () => {
    const asked = stubServices({});
    const result = await call('search_foods', { query: 'a'.repeat(101) });
    expect(result.isError).toBe(true);
    expect(asked).toEqual([]);
  });

  it('refuses an empty or blank query', async () => {
    const asked = stubServices({});
    const result = await call('search_foods', { query: '   ' });
    expect(result.isError).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe('searchFoods', () => {
  it('rethrows an error that is not a service being down', async () => {
    const fetchFn = (async () => new Response('{}', { status: 200 })) as FetchFn;
    vi.spyOn(usda, 'searchUsda').mockRejectedValue(new RangeError('mapping bug'));
    await expect(searchFoods('oreo', 'key', fetchFn)).rejects.toBeInstanceOf(RangeError);
  });
});
describe('lookup_barcode', () => {
  it('answers from USDA when USDA has the product, without asking Open Food Facts', async () => {
    const asked = stubServices({ [USDA]: [json(200, { foods: [USDA_BRANDED] })] });
    const result = await call('lookup_barcode', { barcode: '884912268396' });
    expect(result.structuredContent?.results[0]?.source).toBe('USDA FoodData Central');
    expect(asked).toEqual([USDA]);
  });

  it('falls back to Open Food Facts, with its notice and link, when USDA lacks the product', async () => {
    stubServices({
      [USDA]: [json(200, { foods: [] }), json(200, { foods: [] })],
      [OFF]: [json(200, OFF_OREO)],
    });
    const result = await call('lookup_barcode', { barcode: '0044000032029' });
    const text = result.content[0]!.text;
    expect(result.structuredContent?.results[0]?.source).toBe('Open Food Facts');
    expect(text).toContain('Data from Open Food Facts (ODbL)');
    expect(text).toContain('https://world.openfoodfacts.org/product/0044000032029');
  });

  it('labels a drink per 100 ml', async () => {
    stubServices({ [USDA]: [json(200, { foods: [] })], [OFF]: [json(200, OFF_COKE)] });
    const result = await call('lookup_barcode', { barcode: '5449000000996' });
    const text = result.content[0]!.text;
    expect(text).toContain('Per 100 ml: 43.02 kcal');
    expect(text).toContain('Per serving (330 ml): 141.97 kcal');
  });

  it('falls back to Open Food Facts when USDA is down', async () => {
    stubServices({ [USDA]: [json(503, {})], [OFF]: [json(200, OFF_OREO)] });
    const result = await call('lookup_barcode', { barcode: '0044000032029' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.results[0]?.name).toBe('Oreo');
  });

  it('says no match when both services answered and neither has the product', async () => {
    stubServices({
      [USDA]: [json(200, { foods: [] }), json(200, { foods: [] })],
      [OFF]: [json(404, OFF_NOT_FOUND)],
    });
    const result = await call('lookup_barcode', { barcode: '09318273645120' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toBe(
      "No match for barcode 09318273645120. Try searching by the product's name."
    );
  });

  it('says the lookup is unavailable when one service is down and the other has no match', async () => {
    stubServices({ [USDA]: [new TypeError('network down')], [OFF]: [json(404, OFF_NOT_FOUND)] });
    const result = await call('lookup_barcode', { barcode: '9318273645120' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(UNAVAILABLE_TEXT);
  });

  it.each(['1234567', '123456789012345', '12345abc'])(
    'refuses %s, which is not 8 to 14 digits',
    async (barcode) => {
      const asked = stubServices({});
      const result = await call('lookup_barcode', { barcode });
      expect(result.isError).toBe(true);
      expect(asked).toEqual([]);
    }
  );
});

describe('tool list', () => {
  it('lists both food tools with descriptions next to server_status', async () => {
    const reply = await rpc('tools/list', {}, 3);
    const tools = (reply.result as { tools: { name: string; description?: string }[] }).tools;
    for (const name of ['server_status', 'search_foods', 'lookup_barcode']) {
      expect(tools.find((tool) => tool.name === name)?.description).toBeTruthy();
    }
  });
});
