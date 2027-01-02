// The food log tools: log a food, show a day, change or remove a line, and put the log back to an
// earlier time. No log code reaches an outside service, and eslint.config.js enforces the rule.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  cleanText,
  FoodSourceSchema,
  NUTRIENT_KEYS,
  NUTRIENT_LABELS,
  nutrientLine,
  type Nutrients,
  NutrientsSchema,
  scale,
} from '../food/nutrients';
import { isLogDay, localTime, logDay } from './day';
import type {
  ChangeResult,
  DayChange,
  DayView,
  FoodLog,
  Line,
  LineChanges,
  NewLine,
} from './food-log';

export const NOT_SAVED_TEXT = 'Not saved: the food log is unavailable right now.';
export const UNAVAILABLE_TEXT = 'The food log is unavailable right now.';
const RESTORE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

type LogMethod = 'add' | 'change' | 'remove' | 'day' | 'scheduleRestore' | 'restart';

/** The RPC calls the tools make, typed from FoodLog itself, as a caller gets each answer: a promise. */
export type LogStub = {
  [K in LogMethod]: (...args: Parameters<FoodLog[K]>) => Promise<Awaited<ReturnType<FoodLog[K]>>>;
};

export interface LogToolOptions {
  /** A fresh stub each call: after a failed call, the old stub may be broken. */
  openLog: () => LogStub;
  timeZone: string;
  startsAtHour: number;
  now?: () => Date;
}

type ToolReply = {
  content: { type: 'text'; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const reply = (text: string, structuredContent?: Record<string, unknown>): ToolReply => ({
  content: [{ type: 'text', text }],
  ...(structuredContent ? { structuredContent } : {}),
});
const refuse = (text: string): ToolReply => ({ content: [{ type: 'text', text }], isError: true });

// On a change, a nutrient left out keeps its value; null sets it to n/a.
const ChangedAmountsSchema = NutrientsSchema.partial().refine(
  (n) => Object.values(n).every((value) => value === null || value === undefined || value >= 0),
  'Nutrient amounts are zero or more.'
);
// When logging, a nutrient left out counts as n/a, so "a burrito, 600 calories" logs without six
// nulls.
const AmountsSchema = ChangedAmountsSchema.transform((given) => {
  const full = {} as Nutrients;
  for (const key of NUTRIENT_KEYS) full[key] = given[key] ?? null;
  return full;
});
const DayText = z.string().refine(isLogDay, 'A day is YYYY-MM-DD.');
const LineIdSchema = z.number().int().positive().describe('The line number show_day lists');

function formatLine(line: Line, timeZone: string): string {
  const brand = line.brand ? ` (${line.brand})` : '';
  return `#${line.id} ${line.name}${brand}, ${line.amount}, logged ${localTime(line.loggedAt, timeZone)}: ${nutrientLine(line.nutrients)}`;
}

const lineCount = (count: number) => (count === 1 ? '1 line' : `${count} lines`);

function formatDay(view: DayView, timeZone: string): string {
  if (view.lines.length === 0) return `${view.day}: nothing logged.`;
  const { totals } = view;
  const gaps = Object.entries(totals.missing)
    .filter(([, count]) => count > 0)
    .map(([key, count]) => {
      const name = NUTRIENT_LABELS[key as keyof Nutrients].label || key;
      return `${name} on ${count} of ${lineCount(totals.lines)}`;
    });
  const lacking = gaps.length > 0 ? ` Missing: ${gaps.join(', ')}.` : '';
  return [
    `${view.day}:`,
    ...view.lines.map((line) => formatLine(line, timeZone)),
    `Total (${lineCount(totals.lines)}): ${nutrientLine(totals.nutrients)}.${lacking}`,
  ].join('\n');
}

function formatChange(verb: string, change: DayChange, timeZone: string): ToolReply {
  const text = [
    `${verb} line #${change.line.id}, ${change.line.name}.`,
    ...change.days.map((view) => formatDay(view, timeZone)),
  ].join('\n\n');
  return reply(text, { line: change.line, days: change.days });
}

export function registerLogTools(server: McpServer, options: LogToolOptions): void {
  const { openLog, timeZone, startsAtHour } = options;
  if (!Number.isInteger(startsAtHour) || startsAtHour < 0 || startsAtHour > 23) {
    throw new Error('DAY_STARTS_AT_HOUR must be a whole hour from 0 to 23.');
  }
  const now = options.now ?? (() => new Date());
  const today = () => logDay(now(), timeZone, startsAtHour);
  // At 1 am the calendar's yesterday is still the log's today, so each day field says where days start.
  const dayRule = `A log day starts at ${startsAtHour}:00 on the owner's clock, not at midnight.`;
  const DaySchema = DayText.describe(
    `Only for a day other than today, as YYYY-MM-DD; leave it out for today. ${dayRule}`
  );

  server.registerTool(
    'log_food',
    {
      title: 'Log a food',
      description:
        "Saves one line to the owner's food log. For a food from search_foods or lookup_barcode, give its source, sourceId, per100Unit and per100 numbers, and the quantity in grams or ml; the server works out the line's numbers. For a food neither service has, give source \"owner\" and the numbers for the whole amount, from the owner or a label. Replies with the line and the day's totals.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(200),
        brand: z.string().trim().max(200).optional(),
        source: z.enum([...FoodSourceSchema.options, 'owner']),
        sourceId: z.string().trim().max(50).optional(),
        amount: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe('What was eaten, such as "2 cookies, 22 g"'),
        quantity: z
          .number()
          .positive()
          .max(100000)
          .optional()
          .describe('Grams or ml, for a lookup food'),
        per100Unit: z.enum(['g', 'ml']).optional(),
        per100: AmountsSchema.optional().describe("The lookup's per-100 numbers, unchanged"),
        nutrients: AmountsSchema.optional().describe(
          'For source "owner": the numbers for the whole amount'
        ),
        day: DaySchema.optional(),
      }),
      annotations: { destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      const lookup = input.source !== 'owner';
      if (lookup && (!input.per100 || input.quantity === undefined || !input.per100Unit)) {
        return refuse('Not saved: a lookup food needs per100, per100Unit and quantity.');
      }
      if (!lookup && !input.nutrients)
        return refuse('Not saved: a food with source "owner" needs its nutrients.');
      const line: NewLine = {
        day: input.day ?? today(),
        loggedAt: now().getTime(),
        name: cleanText(input.name) ?? input.name,
        brand: cleanText(input.brand),
        source: input.source,
        sourceId: input.sourceId,
        amount: cleanText(input.amount) ?? input.amount,
        ...(lookup
          ? {
              quantity: input.quantity,
              unit: input.per100Unit,
              per100: input.per100,
              nutrients: scale(input.per100!, input.quantity!),
            }
          : { nutrients: input.nutrients! }),
      };
      let change: DayChange;
      try {
        change = await openLog().add(line);
      } catch {
        return refuse(NOT_SAVED_TEXT);
      }
      return formatChange('Logged', change, timeZone);
    }
  );

  server.registerTool(
    'show_day',
    {
      title: 'Show a day',
      description: `Lists the lines of one day of the owner's food log, with each line's number and logged time, and the day's totals. ${dayRule}`,
      inputSchema: z.object({ day: DaySchema.optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ day }) => {
      let view: DayView;
      try {
        view = await openLog().day(day ?? today());
      } catch {
        return refuse(UNAVAILABLE_TEXT);
      }
      return reply(formatDay(view, timeZone), { day: view });
    }
  );

  server.registerTool(
    'change_entry',
    {
      title: 'Change a line',
      description:
        'Changes one line of the food log. For a lookup food, give a new quantity with a new amount and the server works out the numbers; for an "owner" food, give new nutrients. Give day to move the line to another day. Replies with the totals of each day touched.',
      inputSchema: z.object({
        id: LineIdSchema,
        amount: z.string().trim().min(1).max(100).optional(),
        quantity: z.number().positive().max(100000).optional(),
        nutrients: ChangedAmountsSchema.optional().describe(
          'For an "owner" food: only the numbers that change; the rest stay as logged'
        ),
        day: DayText.optional().describe(`The day to move the line to, as YYYY-MM-DD. ${dayRule}`),
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    async ({ id, amount, quantity, nutrients, day }) => {
      const changes: LineChanges = {};
      if (amount !== undefined) changes.amount = cleanText(amount) ?? amount;
      if (quantity !== undefined) changes.quantity = quantity;
      if (nutrients) changes.nutrients = nutrients;
      if (day !== undefined) changes.day = day;
      if (Object.keys(changes).length === 0) return refuse('Give at least one change.');
      let result: ChangeResult;
      try {
        result = await openLog().change(id, changes);
      } catch {
        return refuse(NOT_SAVED_TEXT);
      }
      if (result.status === 'missing') return refuse(`No line ${id}.`);
      if (result.status === 'refused') {
        const why = {
          'owner-quantity': `Line ${id} has no per-100 numbers to scale; give its new nutrients.`,
          'lookup-nutrients': `Line ${id} is a lookup food; give a new quantity and amount instead of nutrients.`,
          'quantity-without-amount':
            'A new quantity needs a new amount, so the words and the numbers agree.',
          'amount-without-quantity': `Line ${id} is a lookup food; give its new quantity with the new amount, so the numbers follow.`,
        }[result.reason];
        return refuse(`Not saved: ${why}`);
      }
      const moved = result.change.days.length > 1;
      const changed = amount !== undefined || quantity !== undefined || nutrients !== undefined;
      const verb = moved ? (changed ? 'Changed and moved' : 'Moved') : 'Changed';
      return formatChange(verb, result.change, timeZone);
    }
  );

  server.registerTool(
    'remove_entry',
    {
      title: 'Remove a line',
      description: "Removes one line from the food log. Replies with that day's new totals.",
      inputSchema: z.object({ id: LineIdSchema }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      let change: DayChange | null;
      try {
        change = await openLog().remove(id);
      } catch {
        return refuse(NOT_SAVED_TEXT);
      }
      if (!change) return refuse(`No line ${id}.`);
      return formatChange('Removed', change, timeZone);
    }
  );

  server.registerTool(
    'restore_log',
    {
      title: 'Undo the log to a time',
      description:
        'Puts the whole food log back the way it was at a moment in the last 30 days, or reverses an earlier restore with its undo code. Use only when the owner asks to undo his log to a time. Give the time with its Pacific offset: -08:00 in winter, -07:00 in summer, such as 2026-12-31T14:00:00-08:00 for 2 pm on Dec 31.',
      inputSchema: z.object({
        at: z.iso.datetime({ offset: true }).optional(),
        undo: z
          .string()
          .trim()
          .min(1)
          .max(500)
          .optional()
          .describe('The undo code from an earlier restore'),
      }),
      annotations: { destructiveHint: true, openWorldHint: false },
    },
    async ({ at, undo }) => {
      if ((at === undefined) === (undo === undefined))
        return refuse('Give either a time or an undo code.');
      let target: { at: number } | { bookmark: string };
      if (at !== undefined) {
        const ms = Date.parse(at);
        const nowMs = now().getTime();
        if (ms > nowMs) return refuse('That time has not happened yet.');
        if (nowMs - ms > RESTORE_DAYS * DAY_MS) return refuse('The log goes back at most 30 days.');
        target = { at: ms };
      } else {
        target = { bookmark: undo! };
      }
      let scheduled: { undo: string; instanceId: string };
      try {
        scheduled = await openLog().scheduleRestore(target);
      } catch {
        return refuse('Not restored: the food log is unavailable right now. Nothing changed.');
      }
      const undoLine = `To reverse this, call restore_log with undo "${scheduled.undo}".`;
      const whenText =
        'at' in target ? localTime(target.at, timeZone) : 'before the earlier restore';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await openLog().restart();
        } catch {
          // Expected: the restart ends the call along with the old copy.
        }
        let view: DayView;
        try {
          view = await openLog().day(today());
        } catch {
          return reply(
            `The restore is set, but the log could not be read to confirm it ran. ${undoLine}`,
            {
              undo: scheduled.undo,
            }
          );
        }
        if (view.instanceId !== scheduled.instanceId) {
          return reply(
            [
              `The log is back to how it was ${'at' in target ? 'at ' : ''}${whenText}. ${undoLine}`,
              formatDay(view, timeZone),
            ].join('\n\n'),
            { undo: scheduled.undo, day: view }
          );
        }
      }
      return reply(
        `The restore is set but has not run yet. It runs at the log's next restart and will roll back anything logged before then. ${undoLine}`,
        { undo: scheduled.undo }
      );
    }
  );
}
