// The food lookup tools: search by name (USDA and Open Food Facts together) and look up a barcode
// (USDA, then Open Food Facts).
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  type FetchFn,
  type FoodResult,
  FoodResultSchema,
  FoodServiceUnavailable,
  NUTRIENT_LABELS,
  FoodSourceSchema,
  type Nutrients,
  roundFood,
  searchWords,
} from './nutrients';
import { findOffByBarcode, searchOff } from './open-food-facts';
import { findUsdaByBarcode, searchUsda } from './usda';

export const UNAVAILABLE_TEXT = 'The food lookup is unavailable right now. Try again later.';
export const KEY_REFUSED_TEXT =
  "The food lookup is off: USDA refused the server's key. Replace the key with npx wrangler secret put USDA_API_KEY.";
// Shown below Open Food Facts results when USDA refused the key; KEY_REFUSED_TEXT would say the lookup is off.
export const KEY_REFUSED_NOTICE =
  "USDA refused the server's key, so only Open Food Facts results are shown. Replace the key with npx wrangler secret put USDA_API_KEY.";
const SEARCH_AGAIN =
  'search again with more words, such as "raw banana" for a plain food or "oreo original" for a brand';
export const SEARCH_HINT = `If no result is the food itself, ${SEARCH_AGAIN}.`;
export const NO_MATCH_HINT = `To find it, ${SEARCH_AGAIN}.`;
// Each service gives at most this many results, so a reply holds at most ten. Live, the fourth and
// fifth rows held the food itself where three missed it ("cooked bacon", "taco bell crunchy taco").
const PER_SERVICE = 5;

/** The two lists taken in turn, first[0], second[0], first[1] and so on, then the longer one's rest. */
export function alternate<T>(first: T[], second: T[]): T[] {
  const rows: T[] = [];
  for (let i = 0; i < Math.max(first.length, second.length); i++) {
    rows.push(...first.slice(i, i + 1), ...second.slice(i, i + 1));
  }
  return rows;
}
const OFF_NOTICE = 'Data from Open Food Facts (ODbL)';

const ResultsSchema = z.object({ results: z.array(FoodResultSchema) });

type ToolReply = {
  content: { type: 'text'; text: string }[];
  structuredContent?: z.infer<typeof ResultsSchema>;
  isError?: boolean;
};

function nutrientLine(n: Nutrients): string {
  return (Object.keys(NUTRIENT_LABELS) as (keyof Nutrients)[])
    .map((key) => {
      const { label, unit } = NUTRIENT_LABELS[key];
      const value = n[key] === null ? 'n/a' : `${n[key]} ${unit}`;
      return label ? `${label} ${value}` : value;
    })
    .join(', ');
}

export function formatResult(food: FoodResult, index: number): string {
  const brand = food.brand ? ` (${food.brand})` : '';
  const lines = [
    `${index + 1}. ${food.name}${brand}, ${food.source}`,
    `   Per 100 ${food.per100Unit}: ${nutrientLine(food.per100)}`,
  ];
  if (food.perServing) {
    lines.push(`   Per serving (${food.servingText}): ${nutrientLine(food.perServing)}`);
  } else if (food.servingText) {
    lines.push(`   Serving: ${food.servingText}`);
  }
  if (food.source === 'Open Food Facts') lines.push(`   ${OFF_NOTICE}`);
  if (food.sourceUrl) lines.push(`   ${food.sourceUrl}`);
  return lines.join('\n');
}

function found(results: FoodResult[], extraLines: string[] = []): ToolReply {
  // One rounding pass, so every service's numbers reach Claude at the same precision.
  const rounded = results.map(roundFood);
  const text = [rounded.map(formatResult).join('\n\n'), ...extraLines].join('\n\n');
  return {
    content: [{ type: 'text', text }],
    structuredContent: { results: rounded },
  };
}

function noMatch(text: string): ToolReply {
  return { content: [{ type: 'text', text }], structuredContent: { results: [] } };
}

function unavailable(keyRefused: boolean): ToolReply {
  return {
    content: [{ type: 'text', text: keyRefused ? KEY_REFUSED_TEXT : UNAVAILABLE_TEXT }],
    isError: true,
  };
}

// The message holds the service and HTTP status or error name only, never the URL or the key.
function logDown(error: FoodServiceUnavailable): void {
  console.error(`food lookup: ${error.message}`);
}

/** The barcode tool's answer: USDA first, then Open Food Facts, also when USDA is down. */
export async function lookupBarcode(
  barcode: string,
  usdaKey: string,
  fetchFn: FetchFn = fetch
): Promise<ToolReply> {
  const down: FoodServiceUnavailable[] = [];
  for (const find of [
    () => findUsdaByBarcode(barcode, usdaKey, fetchFn),
    () => findOffByBarcode(barcode, fetchFn),
  ]) {
    try {
      const food = await find();
      if (food) return found([food]);
    } catch (error) {
      if (!(error instanceof FoodServiceUnavailable)) throw error;
      logDown(error);
      down.push(error);
    }
  }
  if (down.length > 0) return unavailable(down.some((error) => error.keyRefused));
  return noMatch(`No match for barcode ${barcode}. Try searching by the product's name.`);
}

/** A down service's notice line, shown when the other service has results. */
function downNotice(error: FoodServiceUnavailable): string {
  if (error.keyRefused) return KEY_REFUSED_NOTICE;
  const others = FoodSourceSchema.options.filter((service) => service !== error.service);
  return `${error.service} was unavailable, so only ${others.join(' and ')} results are shown.`;
}

/**
 * The name search's answer: USDA's top 5 and Open Food Facts' 5 most-scanned, asked together and
 * taken in turn, USDA first. A
 * service that is down leaves out its results with a notice; no results and a service down give the
 * unavailable reply, as the barcode tool does.
 */
export async function searchFoods(
  query: string,
  usdaKey: string,
  fetchFn: FetchFn = fetch
): Promise<ToolReply> {
  // Words that are only search syntax ("???") would match everything, so neither service is asked.
  if (!searchWords(query)) return noMatch(`No match for "${query}". ${NO_MATCH_HINT}`);
  const settled = await Promise.allSettled(
    [searchUsda(query, usdaKey, fetchFn), searchOff(query, fetchFn)].map((search) =>
      search.then((foods) => foods.slice(0, PER_SERVICE))
    )
  );
  const lists: FoodResult[][] = [];
  const down: FoodServiceUnavailable[] = [];
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') lists.push(outcome.value);
    else if (outcome.reason instanceof FoodServiceUnavailable) down.push(outcome.reason);
    // A mapping bug must fail loudly, not read as a service being down.
    else throw outcome.reason;
  }
  down.forEach(logDown);
  // Turn about, so a brand's own package is not pushed below five USDA foods made with it.
  const results = alternate(lists[0] ?? [], lists[1] ?? []);
  const keyRefused = down.some((error) => error.keyRefused);
  if (results.length === 0) {
    return down.length > 0
      ? unavailable(keyRefused)
      : noMatch(`No match for "${query}". ${NO_MATCH_HINT}`);
  }
  return found(results, [...down.map(downNotice), SEARCH_HINT]);
}

const FACTS =
  'calories, protein, carbs, fat, fiber, sugar and sodium per 100 g (per 100 ml for a drink), and per serving when the label gives the serving in that unit';

export function registerFoodTools(server: McpServer, { usdaKey }: { usdaKey: string }): void {
  server.registerTool(
    'search_foods',
    {
      title: 'Search foods',
      description: `Nutrition facts for up to ten foods matching a name. Up to five come from USDA FoodData Central and up to five packaged products from Open Food Facts, from any country, the most-scanned first. The rows alternate, USDA first, and each names its service. Each gives ${FACTS}. When both services have the same food, use USDA's numbers. Search a brand by its name alone first: "oreo", not "oreo cookies"; extra words can push the product itself out of the results. Some results are desserts or other foods made with it; skip those for the product itself. An Open Food Facts package from another country is fine to use; say which country it is from. For a plain food, name its form: "raw banana", not "banana". If no result is the food itself (the cookie, not a cereal or ice cream made with it), search again with more words before answering.`,
      inputSchema: z.object({
        query: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('Food name, such as "oreo" or "raw banana"'),
      }),
      outputSchema: ResultsSchema,
    },
    async ({ query }) => searchFoods(query, usdaKey)
  );

  server.registerTool(
    'lookup_barcode',
    {
      title: 'Look up a barcode',
      description: `Nutrition facts for the packaged food with this UPC or EAN barcode, from USDA FoodData Central or else Open Food Facts: ${FACTS}.`,
      inputSchema: z.object({
        barcode: z
          .string()
          .trim()
          .regex(/^\d{8,14}$/, 'A barcode is 8 to 14 digits.')
          .describe('The digits under the barcode'),
      }),
      outputSchema: ResultsSchema,
    },
    async ({ barcode }) => lookupBarcode(barcode, usdaKey)
  );
}
