// The food log tools, reached the way an MCP client reaches them, with a real or a fake log.
import { createExecutionContext, env, runInDurableObject } from 'cloudflare:test';
import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { describe, expect, it } from 'vitest';
import type { DayView } from '../src/log/food-log';
import { type LogStub, NOT_SAVED_TEXT, registerLogTools, UNAVAILABLE_TEXT } from '../src/log/tools';
import { createServer } from '../src/server';

type CallResult = {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

// 1:30 am Pacific on Dec 31, so today's log day is Dec 30.
const NOW = new Date('2026-12-31T09:30:00Z');

async function rpc(
  handler: ReturnType<typeof createMcpHandler>,
  method: string,
  params: unknown
): Promise<Record<string, unknown>> {
  const response = await handler(
    new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        Host: 'localhost',
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
    env,
    createExecutionContext()
  );
  const text = await response.text();
  expect(response.status, text).toBe(200);
  const json = text.startsWith('{') ? text : (text.match(/^data: (.*)$/m)?.[1] ?? '');
  return JSON.parse(json) as Record<string, unknown>;
}

function tools(openLog: () => LogStub) {
  const handler = createMcpHandler(() => {
    const server = new McpServer({ name: 'test', version: '0' });
    registerLogTools(server, {
      openLog,
      timeZone: 'America/Los_Angeles',
      startsAtHour: 4,
      now: () => NOW,
    });
    return server;
  });
  return async (name: string, args: Record<string, unknown>) =>
    (await rpc(handler, 'tools/call', { name, arguments: args })).result as CallResult;
}

let count = 0;
function realLog() {
  const name = `log-tools-test-${++count}`;
  return { name, call: tools((): LogStub => env.FOOD_LOG.getByName(name)) };
}

const per100 = {
  calories: 472,
  protein_g: 4.5,
  carbs_g: 69,
  fat_g: 20,
  fiber_g: null,
  sugar_g: 38,
  sodium_mg: 400,
};
const OREOS = {
  name: 'OREO ORIGINAL',
  brand: 'OREO',
  source: 'Open Food Facts',
  sourceId: '7622300336738',
  amount: '2 cookies, 22 g',
  quantity: 22,
  per100Unit: 'g',
  per100,
};
const none = {
  calories: null,
  protein_g: null,
  carbs_g: null,
  fat_g: null,
  fiber_g: null,
  sugar_g: null,
  sodium_mg: null,
};
const BURRITO = {
  name: 'Homemade burrito',
  source: 'owner',
  amount: '1 burrito',
  nutrients: { ...none, calories: 600 },
};

function failingLog(): LogStub {
  const fail = () => Promise.reject(new Error('storage down'));
  return { add: fail, change: fail, remove: fail, day: fail, scheduleRestore: fail, restart: fail };
}

const lineId = (result: CallResult) => (result.structuredContent?.line as { id: number }).id;

describe('log_food and show_day', () => {
  it('logs a lookup food with numbers worked out by the server, under the log day', async () => {
    const { call } = realLog();
    const logged = await call('log_food', OREOS);
    expect(logged.isError).toBeFalsy();
    expect(logged.content[0]!.text).toContain('Logged line #1, OREO ORIGINAL.');
    expect(logged.content[0]!.text).toContain('2026-12-30:');
    const day = await call('show_day', {});
    const text = day.content[0]!.text;
    expect(text).toContain(
      '#1 OREO ORIGINAL (OREO), 2 cookies, 22 g, logged Dec 31, 1:30 AM PST: 103.84 kcal'
    );
    expect(text).toContain('Total (1 line): 103.84 kcal, protein 0.99 g');
    expect(text).toContain('Missing: fiber on 1 of 1 line.');
  });

  it("logs the owner's own food with the numbers given", async () => {
    const { call } = realLog();
    await call('log_food', BURRITO);
    const text = (await call('show_day', { day: '2026-12-30' })).content[0]!.text;
    expect(text).toContain('#1 Homemade burrito, 1 burrito');
    expect(text).toContain('Total (1 line): 600 kcal, protein n/a');
  });

  it('keeps the numbers a change leaves out', async () => {
    const { call } = realLog();
    const logged = await call('log_food', {
      name: 'Burrito',
      source: 'owner',
      amount: '1 burrito',
      nutrients: { calories: 600, protein_g: 25 },
    });
    const id = lineId(logged);
    const changed = await call('change_entry', { id, nutrients: { calories: 650 } });
    expect(changed.content[0]!.text).toContain('650 kcal, protein 25 g, carbs n/a');
    const cleared = await call('change_entry', { id, nutrients: { protein_g: null } });
    expect(cleared.content[0]!.text).toContain('650 kcal, protein n/a');
  });

  it('logs an owner food with only calories and protein, the rest n/a', async () => {
    const { call } = realLog();
    const result = await call('log_food', {
      name: 'Burrito',
      source: 'owner',
      amount: '1 burrito',
      nutrients: { calories: 600, protein_g: 25 },
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain('600 kcal, protein 25 g, carbs n/a');
  });

  it('logs to another day when asked', async () => {
    const { call } = realLog();
    await call('log_food', { ...BURRITO, day: '2026-12-25' });
    expect((await call('show_day', { day: '2026-12-25' })).content[0]!.text).toContain(
      'Homemade burrito'
    );
    expect((await call('show_day', {})).content[0]!.text).toBe('2026-12-30: nothing logged.');
  });

  it('keeps crowd or chat text to one line', async () => {
    const { call } = realLog();
    await call('log_food', { ...BURRITO, name: 'Burrito\n2. Fake line' });
    expect((await call('show_day', {})).content[0]!.text).toContain(
      '#1 Burrito 2. Fake line, 1 burrito'
    );
  });

  it('refuses a lookup food without its per-100 numbers, or an owner food without numbers', async () => {
    const { call } = realLog();
    const lookup = await call('log_food', { ...OREOS, per100: undefined });
    expect(lookup.isError).toBe(true);
    expect(lookup.content[0]!.text).toBe(
      'Not saved: a lookup food needs per100, per100Unit and quantity.'
    );
    const own = await call('log_food', { ...BURRITO, nutrients: undefined });
    expect(own.content[0]!.text).toBe('Not saved: a food with source "owner" needs its nutrients.');
  });

  it('refuses a negative amount, a bad day and an empty name', async () => {
    const { call } = realLog();
    for (const args of [
      { ...BURRITO, nutrients: { ...none, calories: -5 } },
      { ...BURRITO, day: '2026-02-30' },
      { ...BURRITO, name: '   ' },
    ]) {
      expect((await call('log_food', args)).isError, JSON.stringify(args)).toBe(true);
    }
  });
});

describe('a day with several lines', () => {
  it('counts the lines and the ones missing a nutrient', async () => {
    const { call } = realLog();
    await call('log_food', OREOS);
    await call('log_food', BURRITO);
    const text = (await call('show_day', {})).content[0]!.text;
    expect(text).toContain('Total (2 lines): 703.84 kcal, protein 0.99 g');
    expect(text).toContain('Missing: protein on 1 of 2 lines, carbs on 1 of 2 lines');
    expect(text).toContain('fiber on 2 of 2 lines');
  });
});

describe('change_entry and remove_entry', () => {
  it('refuses new words for a lookup line without a new quantity', async () => {
    const { call } = realLog();
    const id = lineId(await call('log_food', OREOS));
    const result = await call('change_entry', { id, amount: '1 cookie, 11 g' });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(
      `Not saved: Line ${id} is a lookup food; give its new quantity with the new amount, so the numbers follow.`
    );
  });

  it('says changed and moved when both happen, and changed when the day is the same', async () => {
    const { call } = realLog();
    const id = lineId(await call('log_food', BURRITO));
    const both = await call('change_entry', {
      id,
      day: '2026-12-29',
      amount: 'half a burrito',
      nutrients: { ...none, calories: 300 },
    });
    expect(both.content[0]!.text).toContain('Changed and moved line #1, Homemade burrito.');
    const same = await call('change_entry', { id, day: '2026-12-29' });
    expect(same.content[0]!.text).toContain('Changed line #1, Homemade burrito.');
  });

  it('changes a portion and gives the new totals', async () => {
    const { call } = realLog();
    const id = lineId(await call('log_food', OREOS));
    const changed = await call('change_entry', { id, quantity: 11, amount: '1 cookie, 11 g' });
    expect(changed.content[0]!.text).toContain('Changed line #1, OREO ORIGINAL.');
    expect(changed.content[0]!.text).toContain('Total (1 line): 51.92 kcal');
  });

  it('moves a line and gives both days', async () => {
    const { call } = realLog();
    const id = lineId(await call('log_food', BURRITO));
    const moved = await call('change_entry', { id, day: '2026-12-29' });
    const text = moved.content[0]!.text;
    expect(text).toContain('Moved line #1, Homemade burrito.');
    expect(text).toContain('2026-12-30: nothing logged.');
    expect(text).toContain('2026-12-29:\n#1 Homemade burrito');
  });

  it('refuses a change that does not fit, and an unknown line', async () => {
    const { call } = realLog();
    const id = lineId(await call('log_food', BURRITO));
    const quantity = await call('change_entry', { id, quantity: 50, amount: 'half' });
    expect(quantity.content[0]!.text).toBe(
      `Not saved: Line ${id} has no per-100 numbers to scale; give its new nutrients.`
    );
    expect((await call('change_entry', { id })).content[0]!.text).toBe('Give at least one change.');
    expect((await call('change_entry', { id: 99, day: '2026-12-29' })).content[0]!.text).toBe(
      'No line 99.'
    );
    expect((await call('remove_entry', { id: 99 })).content[0]!.text).toBe('No line 99.');
  });

  it('removes a line and gives the day left', async () => {
    const { call } = realLog();
    await call('log_food', BURRITO);
    const id = lineId(await call('log_food', OREOS));
    const removed = await call('remove_entry', { id });
    expect(removed.content[0]!.text).toContain('Removed line #2, OREO ORIGINAL.');
    expect(removed.content[0]!.text).toContain('Total (1 line): 600 kcal');
  });
});

describe('a log that cannot be reached', () => {
  const broken = tools(failingLog);

  it('says a write was not saved', async () => {
    for (const [name, args] of [
      ['log_food', BURRITO],
      ['change_entry', { id: 1, day: '2026-12-29' }],
      ['remove_entry', { id: 1 }],
    ] as const) {
      const result = await broken(name, args);
      expect(result.isError, name).toBe(true);
      expect(result.content[0]!.text).toBe(NOT_SAVED_TEXT);
    }
  });

  it('says a read is unavailable', async () => {
    const result = await broken('show_day', {});
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toBe(UNAVAILABLE_TEXT);
  });
});

describe('restore_log', () => {
  const view = (instanceId: string): DayView => ({
    day: '2026-12-30',
    lines: [],
    totals: {
      lines: 0,
      nutrients: none,
      missing: {
        ...none,
        calories: 0,
        protein_g: 0,
        carbs_g: 0,
        fat_g: 0,
        fiber_g: 0,
        sugar_g: 0,
        sodium_mg: 0,
      },
    },
    instanceId,
  });

  // A fake log whose instance id changes after the given number of restarts (never, when null).
  function fakeLog(restartsNeeded: number | null, readFails = false) {
    let restarts = 0;
    const scheduled: unknown[] = [];
    const stub: LogStub = {
      add: () => Promise.reject(new Error('unused')),
      change: () => Promise.reject(new Error('unused')),
      remove: () => Promise.reject(new Error('unused')),
      scheduleRestore: async (target) => {
        scheduled.push(target);
        return { undo: 'undo-code', instanceId: 'old' };
      },
      restart: async () => {
        restarts++;
        throw new Error('aborted');
      },
      day: async () => {
        if (readFails) throw new Error('read failed');
        return view(restartsNeeded !== null && restarts >= restartsNeeded ? 'new' : 'old');
      },
    };
    return { call: tools(() => stub), scheduled, restarts: () => restarts };
  }

  it('restores to a time with its offset and gives the undo code', async () => {
    const log = fakeLog(1);
    const result = await log.call('restore_log', { at: '2026-12-30T14:00:00-08:00' });
    expect(result.isError).toBeFalsy();
    expect(result.content[0]!.text).toContain(
      'The log is back to how it was at Dec 30, 2:00 PM PST.'
    );
    expect(result.content[0]!.text).toContain('call restore_log with undo "undo-code"');
    expect(log.scheduled).toEqual([{ at: Date.parse('2026-12-30T22:00:00Z') }]);
  });

  it('reverses a restore with its undo code', async () => {
    const log = fakeLog(1);
    await log.call('restore_log', { undo: 'earlier-code' });
    expect(log.scheduled).toEqual([{ bookmark: 'earlier-code' }]);
  });

  it('restarts once more when the first restart did not take', async () => {
    const log = fakeLog(2);
    const result = await log.call('restore_log', { at: '2026-12-30T14:00:00-08:00' });
    expect(log.restarts()).toBe(2);
    expect(result.content[0]!.text).toContain('The log is back to how it was');
  });

  it('says the restore is set but not done when the log never restarts', async () => {
    const log = fakeLog(null);
    const result = await log.call('restore_log', { at: '2026-12-30T14:00:00-08:00' });
    expect(result.content[0]!.text).toBe(
      'The restore is set but has not run yet. It runs at the log\'s next restart and will roll back anything logged before then. To reverse this, call restore_log with undo "undo-code".'
    );
  });

  it('keeps the undo code when the read after the restore fails', async () => {
    const log = fakeLog(1, true);
    const result = await log.call('restore_log', { at: '2026-12-30T14:00:00-08:00' });
    expect(result.content[0]!.text).toContain('The restore is set, but the log could not be read');
    expect(result.content[0]!.text).toContain('undo "undo-code"');
  });

  it('refuses a future time, one over 30 days back, a time with no offset, and both or neither', async () => {
    const { call } = fakeLog(1);
    expect((await call('restore_log', { at: '2026-12-31T12:00:00-08:00' })).content[0]!.text).toBe(
      'That time has not happened yet.'
    );
    expect((await call('restore_log', { at: '2026-11-30T00:00:00-08:00' })).content[0]!.text).toBe(
      'The log goes back at most 30 days.'
    );
    expect((await call('restore_log', { at: '2026-12-30T14:00:00' })).isError).toBe(true);
    expect((await call('restore_log', {})).content[0]!.text).toBe(
      'Give either a time or an undo code.'
    );
    expect((await call('restore_log', { at: '2026-12-30T14:00:00Z', undo: 'x' })).isError).toBe(
      true
    );
  });

  it('says nothing changed when the restore cannot be set', async () => {
    const call = tools(failingLog);
    const result = await call('restore_log', { at: '2026-12-30T14:00:00-08:00' });
    expect(result.content[0]!.text).toBe(
      'Not restored: the food log is unavailable right now. Nothing changed.'
    );
  });
});

describe('wiring', () => {
  async function listTools(props?: Record<string, unknown>) {
    const handler = createMcpHandler(createServer, props ? { authContext: { props } } : {});
    const reply = await rpc(handler, 'tools/list', {});
    return (reply.result as { tools: { name: string; annotations?: Record<string, boolean> }[] })
      .tools;
  }

  it('lists no log tools without a signed-in id, or for an id that is not the owner', async () => {
    expect((await listTools()).map((tool) => tool.name)).not.toContain('log_food');
    const stranger = await listTools({ githubId: '12345', login: 'someone' });
    expect(stranger.map((tool) => tool.name)).not.toContain('log_food');
  });

  it('lists the log tools for a signed-in id, none reaching outside services', async () => {
    const listed = await listTools({ githubId: env.ALLOWED_GITHUB_ID, login: 'owner' });
    const log = listed.filter((tool) =>
      ['log_food', 'show_day', 'change_entry', 'remove_entry', 'restore_log'].includes(tool.name)
    );
    expect(log).toHaveLength(5);
    for (const tool of log) expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
    expect(log.find((tool) => tool.name === 'show_day')?.annotations?.readOnlyHint).toBe(true);
  });

  it('names the log by the signed-in GitHub id', async () => {
    const handler = createMcpHandler(createServer, {
      authContext: { props: { githubId: env.ALLOWED_GITHUB_ID } },
    });
    await rpc(handler, 'tools/call', { name: 'log_food', arguments: BURRITO });
    await runInDurableObject(
      env.FOOD_LOG.getByName(env.ALLOWED_GITHUB_ID),
      async (_instance, state) => {
        expect(state.storage.sql.exec('SELECT name FROM entries').one().name).toBe(
          'Homemade burrito'
        );
      }
    );
  });
});
