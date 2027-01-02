// The food log's storage, through the Durable Object's RPC calls.
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { NUTRIENT_KEYS, type Nutrients } from '../src/food/nutrients';
import { type FoodLog, MIGRATIONS, type NewLine } from '../src/log/food-log';

const n = (calories: number | null, protein_g: number | null = null): Nutrients => ({
  calories,
  protein_g,
  carbs_g: null,
  fat_g: null,
  fiber_g: null,
  sugar_g: null,
  sodium_mg: null,
});

const OREO_PER100 = n(472, 4.5);
const oreo = (day: string, loggedAt = 1): NewLine => ({
  day,
  loggedAt,
  name: 'OREO ORIGINAL',
  brand: 'OREO',
  source: 'Open Food Facts',
  sourceId: '7622300336738',
  amount: '2 cookies, 22 g',
  quantity: 22,
  unit: 'g',
  per100: OREO_PER100,
  nutrients: n(103.84, 0.99),
});
const burrito = (day: string): NewLine => ({
  day,
  loggedAt: 2,
  name: 'Homemade burrito',
  source: 'owner',
  amount: '1 burrito',
  nutrients: n(600),
});

let count = 0;
const openLog = () => env.FOOD_LOG.getByName(`food-log-test-${++count}`);

describe('FoodLog', () => {
  it('adds a line and reads the day back with totals', async () => {
    const log = openLog();
    const change = await log.add(oreo('2026-12-30'));
    expect(change.line.name).toBe('OREO ORIGINAL');
    const view = await log.day('2026-12-30');
    expect(view.lines).toHaveLength(1);
    expect(view.lines[0]).toMatchObject({
      amount: '2 cookies, 22 g',
      quantity: 22,
      per100: OREO_PER100,
    });
    expect(view.totals.nutrients.calories).toBe(103.84);
    expect(view.totals.missing.fiber_g).toBe(1);
  });

  it('keeps days apart and totals a nutrient only lines have', async () => {
    const log = openLog();
    await log.add(oreo('2026-12-30'));
    await log.add(burrito('2026-12-30'));
    await log.add(burrito('2026-12-31'));
    const view = await log.day('2026-12-30');
    expect(view.totals.lines).toBe(2);
    expect(view.totals.nutrients.calories).toBe(703.84);
    expect(view.totals.nutrients.protein_g).toBe(0.99);
    expect(view.totals.missing.protein_g).toBe(1);
    expect(view.totals.nutrients.fiber_g).toBeNull();
    expect((await log.day('2026-12-29')).lines).toEqual([]);
  });

  it('rounds the totals to reply precision', async () => {
    const log = openLog();
    for (const calories of [0.1, 0.2])
      await log.add({ ...burrito('2026-12-30'), nutrients: n(calories) });
    expect((await log.day('2026-12-30')).totals.nutrients.calories).toBe(0.3);
  });

  it('rescales a lookup line from its per-100 numbers', async () => {
    const log = openLog();
    const { line } = await log.add(oreo('2026-12-30'));
    const result = await log.change(line.id, { quantity: 11, amount: '1 cookie, 11 g' });
    expect(result.status).toBe('changed');
    const view = await log.day('2026-12-30');
    expect(view.lines[0]).toMatchObject({ amount: '1 cookie, 11 g', quantity: 11 });
    expect(view.lines[0]?.nutrients.calories).toBe(51.92);
  });

  it('moves a line and gives both days', async () => {
    const log = openLog();
    const { line } = await log.add(burrito('2026-12-31'));
    const result = await log.change(line.id, { day: '2026-12-30' });
    if (result.status !== 'changed') throw new Error(result.status);
    expect(result.change.days.map((view) => [view.day, view.lines.length])).toEqual([
      ['2026-12-31', 0],
      ['2026-12-30', 1],
    ]);
  });

  it('refuses a change that does not fit the line', async () => {
    const log = openLog();
    const lookup = (await log.add(oreo('2026-12-30'))).line.id;
    const own = (await log.add(burrito('2026-12-30'))).line.id;
    expect(await log.change(own, { quantity: 50, amount: 'half' })).toEqual({
      status: 'refused',
      reason: 'owner-quantity',
    });
    expect(await log.change(lookup, { nutrients: n(1) })).toEqual({
      status: 'refused',
      reason: 'lookup-nutrients',
    });
    expect(await log.change(lookup, { quantity: 11 })).toEqual({
      status: 'refused',
      reason: 'quantity-without-amount',
    });
  });

  it('removes a line, gives its day, and never reuses its number', async () => {
    const log = openLog();
    await log.add(burrito('2026-12-30'));
    const { line } = await log.add(oreo('2026-12-30'));
    const removed = await log.remove(line.id);
    expect(removed?.days[0]?.totals.lines).toBe(1);
    const next = await log.add(oreo('2026-12-30'));
    expect(next.line.id).toBeGreaterThan(line.id);
  });

  it('answers an unknown line with null or missing', async () => {
    const log = openLog();
    expect(await log.remove(99)).toBeNull();
    expect(await log.change(99, { day: '2026-12-30' })).toEqual({ status: 'missing' });
  });

  it('runs each migration once and stores the version', async () => {
    const log = openLog();
    await log.day('2026-12-30');
    await runInDurableObject(log, async (instance: FoodLog, state) => {
      const version = state.storage.sql.exec('SELECT version FROM schema_version').one().version;
      expect(version).toBe(MIGRATIONS.length);
      const columns = state.storage.sql
        .exec('PRAGMA table_info(entries)')
        .toArray()
        .map((row) => String(row.name));
      // Every nutrient the replies know has a column, so none is dropped when logged. Compared as a
      // set: a later migration's ADD COLUMN always lands at the end, whatever the reply order.
      const nutrientColumns = columns.filter((name) => (NUTRIENT_KEYS as string[]).includes(name));
      expect(nutrientColumns.sort()).toEqual([...NUTRIENT_KEYS].sort());
      expect(instance.instanceId).toMatch(/^[0-9a-f-]{36}$/);
      // A restore rewinds the whole object, so only the log may live here (design/15-food-log.md).
      const tables = state.storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray()
        .map((row) => String(row.name))
        .filter((name) => !name.startsWith('sqlite_') && !name.startsWith('_cf_'));
      expect(tables.sort()).toEqual(['entries', 'schema_version']);
    });
  });
});
