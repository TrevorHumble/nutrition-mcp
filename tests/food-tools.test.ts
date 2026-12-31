// The food tools, reached the way an MCP client reaches them, with the outside services faked.
import { createExecutionContext, env } from 'cloudflare:test';
import { createMcpHandler } from 'agents/mcp/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KEY_REFUSED_TEXT, UNAVAILABLE_TEXT } from '../src/food/tools';
import { createServer } from '../src/server';
import { OFF_NOT_FOUND, OFF_COKE, OFF_OREO, USDA_BRANDED, USDA_SR_LEGACY } from './food-fakes';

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

afterEach(() => {
  vi.restoreAllMocks();
});

describe('search_foods', () => {
  it('answers with each food, its source and its numbers', async () => {
    stubServices({ [USDA]: [json(200, { foods: [USDA_BRANDED, USDA_SR_LEGACY] })] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.results).toHaveLength(2);
    const text = result.content[0]!.text;
    expect(text).toContain("1. OREO CEREAL, OREO (OREO O'S), USDA FoodData Central");
    expect(text).toContain(
      'Per 100 g: 400 kcal, protein 3.33 g, carbs 83.3 g, fat 5 g, fiber 3.3 g, sugar 43.3 g, sodium 500 mg'
    );
    expect(text).toContain('Per serving (1 cup (30 g)): 120 kcal');
    expect(text).toContain('2. Bananas, raw, USDA FoodData Central');
    expect(text).toContain('fiber n/a');
  });

  it('says no match and suggests other words when USDA finds nothing', async () => {
    stubServices({ [USDA]: [json(200, { foods: [] })] });
    const result = await call('search_foods', { query: 'zzzz' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toBe('No match for "zzzz". Try other words.');
  });

  it('says the lookup is unavailable, with no numbers, when USDA is out of lookups', async () => {
    stubServices({ [USDA]: [json(429, { error: { code: 'OVER_RATE_LIMIT' } })] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(UNAVAILABLE_TEXT);
    expect(result.structuredContent).toBeUndefined();
  });

  it('says the USDA key was refused when USDA answers 403', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubServices({ [USDA]: [json(403, { error: { code: 'API_KEY_INVALID' } })] });
    const result = await call('search_foods', { query: 'oreo' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(KEY_REFUSED_TEXT);
    expect(errors).toHaveBeenCalledWith('food lookup: USDA FoodData Central: HTTP 403');
    expect(String(errors.mock.calls)).not.toContain('test-usda-key');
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
