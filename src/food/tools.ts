// The food lookup tools: search by name (USDA) and look up a barcode (USDA, then Open Food Facts).
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  type FetchFn,
  type FoodResult,
  FoodResultSchema,
  FoodServiceUnavailable,
  NUTRIENT_LABELS,
  type Nutrients,
} from './nutrients';
import { findOffByBarcode } from './open-food-facts';
import { findUsdaByBarcode, searchUsda } from './usda';

export const UNAVAILABLE_TEXT = 'The food lookup is unavailable right now. Try again later.';
export const KEY_REFUSED_TEXT =
  "The food lookup is off: USDA refused the server's key. Replace the key with npx wrangler secret put USDA_API_KEY.";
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

function found(results: FoodResult[]): ToolReply {
  return {
    content: [{ type: 'text', text: results.map(formatResult).join('\n\n') }],
    structuredContent: { results },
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

export async function searchFoods(
  query: string,
  usdaKey: string,
  fetchFn: FetchFn = fetch
): Promise<ToolReply> {
  try {
    const results = await searchUsda(query, usdaKey, fetchFn);
    return results.length > 0
      ? found(results)
      : noMatch(`No match for "${query}". Try other words.`);
  } catch (error) {
    if (!(error instanceof FoodServiceUnavailable)) throw error;
    logDown(error);
    return unavailable(error.keyRefused);
  }
}

const FACTS =
  'calories, protein, carbs, fat, fiber, sugar and sodium per 100 g (per 100 ml for a drink), and per serving when the label gives the serving in that unit';

export function registerFoodTools(server: McpServer, { usdaKey }: { usdaKey: string }): void {
  server.registerTool(
    'search_foods',
    {
      title: 'Search foods',
      description: `Nutrition facts for up to five foods matching a name, from USDA FoodData Central: ${FACTS}. USDA matches words, not meaning, so name the kind of food: "oreo cookies", not "oreo"; "raw banana", not "banana". If no result is the food itself (the cookie, not a cereal or ice cream made with it), search again with more words before answering.`,
      inputSchema: z.object({
        query: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('Food name with its kind, such as "oreo cookies" or "raw banana"'),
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
