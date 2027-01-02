// The owner's food log: one SQLite-backed Durable Object per signed-in GitHub id. Each line keeps
// the numbers it was logged with, so a day's total never changes unless a line does.
import { DurableObject } from 'cloudflare:workers';
import { type FoodSource, NUTRIENT_KEYS, type Nutrients, round, scale } from '../food/nutrients';

/** Where a line's numbers came from: a lookup service, or the owner. */
export type LineSource = FoodSource | 'owner';

export interface NewLine {
  day: string;
  loggedAt: number;
  name: string;
  brand?: string;
  source: LineSource;
  sourceId?: string;
  /** What the owner ate, in words, such as "2 cookies, 22 g". */
  amount: string;
  /** A lookup line's grams or ml; its nutrients are per100 scaled by this amount. */
  quantity?: number;
  unit?: 'g' | 'ml';
  per100?: Nutrients;
  /** The numbers for the whole amount. */
  nutrients: Nutrients;
}

export interface Line {
  id: number;
  day: string;
  loggedAt: number;
  name: string;
  brand: string | null;
  source: LineSource;
  sourceId: string | null;
  amount: string;
  quantity: number | null;
  unit: 'g' | 'ml' | null;
  per100: Nutrients | null;
  nutrients: Nutrients;
}

export interface Totals {
  lines: number;
  nutrients: Nutrients;
  /** Per nutrient, the count of lines with no value for the nutrient. */
  missing: Record<keyof Nutrients, number>;
}

export interface DayView {
  day: string;
  lines: Line[];
  totals: Totals;
  /** Made fresh each time the object starts, so a caller can tell a restart happened. */
  instanceId: string;
}

export interface DayChange {
  line: { id: number; name: string };
  /** Each day the write touched: the line's day, and after a move, its new day too. */
  days: DayView[];
}

export interface LineChanges {
  amount?: string;
  quantity?: number;
  /** Only the nutrients that change: one left out keeps its value, and null sets it to n/a. */
  nutrients?: Partial<Nutrients>;
  day?: string;
}

export type ChangeResult =
  | { status: 'changed'; change: DayChange }
  | { status: 'missing' }
  | {
      status: 'refused';
      reason:
        | 'owner-quantity'
        | 'lookup-nutrients'
        | 'quantity-without-amount'
        | 'amount-without-quantity';
    };

/**
 * Schema changes in order, each a list of statements. Never edit one that has shipped; add the next.
 * Each is written out in full, never built from NUTRIENT_KEYS: a shipped step must not change when
 * the code does. A new nutrient needs a new step adding its column, and the column test fails until
 * one does. A restore can bring back an older schema, and the constructor then runs the later steps
 * again. This object holds only the log, because a restore rewinds the whole object (design/15-food-log.md).
 */
export const MIGRATIONS: string[][] = [
  [
    'CREATE TABLE entries (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, logged_at INTEGER NOT NULL, name TEXT NOT NULL, brand TEXT, source TEXT NOT NULL, source_id TEXT, amount TEXT NOT NULL, quantity REAL, unit TEXT, per100 TEXT, calories REAL, protein_g REAL, carbs_g REAL, fat_g REAL, fiber_g REAL, sugar_g REAL, sodium_mg REAL)',
    'CREATE INDEX entries_day ON entries (day)',
  ],
];

type Row = Record<string, SqlStorageValue>;

/** Stored per-100 JSON, read key by key: a line saved before a nutrient existed reads it as n/a. */
function storedPer100(json: string): Nutrients {
  const saved = JSON.parse(json) as Partial<Record<keyof Nutrients, number | null>>;
  const per100 = {} as Nutrients;
  for (const key of NUTRIENT_KEYS) per100[key] = saved[key] ?? null;
  return per100;
}

function toLine(row: Row): Line {
  const nutrients = {} as Nutrients;
  for (const key of NUTRIENT_KEYS) nutrients[key] = row[key] === null ? null : Number(row[key]);
  return {
    id: Number(row.id),
    day: String(row.day),
    loggedAt: Number(row.logged_at),
    name: String(row.name),
    brand: row.brand === null ? null : String(row.brand),
    source: String(row.source) as LineSource,
    sourceId: row.source_id === null ? null : String(row.source_id),
    amount: String(row.amount),
    quantity: row.quantity === null ? null : Number(row.quantity),
    unit: row.unit === null ? null : (String(row.unit) as 'g' | 'ml'),
    per100: row.per100 === null ? null : storedPer100(String(row.per100)),
    nutrients,
  };
}

export class FoodLog extends DurableObject {
  readonly instanceId = crypto.randomUUID();
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    void ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  private migrate(): void {
    // sql.exec cannot run BEGIN, so the steps and the version move together in transactionSync.
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
      const row = this.sql.exec('SELECT version FROM schema_version').toArray()[0];
      const current = row ? Number(row.version) : 0;
      for (const step of MIGRATIONS.slice(current))
        for (const statement of step) this.sql.exec(statement);
      if (!row) this.sql.exec('INSERT INTO schema_version (version) VALUES (?)', MIGRATIONS.length);
      else if (current < MIGRATIONS.length)
        this.sql.exec('UPDATE schema_version SET version = ?', MIGRATIONS.length);
    });
  }

  private find(id: number): Line | null {
    const row = this.sql.exec('SELECT * FROM entries WHERE id = ?', id).toArray()[0];
    return row ? toLine(row) : null;
  }

  /** The day's totals: a sum is n/a only when every line lacks that nutrient. */
  totals(day: string): Totals {
    const sums = NUTRIENT_KEYS.map((key) => `SUM(${key}) AS ${key}, COUNT(${key}) AS n_${key}`);
    const row = this.sql
      .exec(`SELECT COUNT(*) AS lines, ${sums.join(', ')} FROM entries WHERE day = ?`, day)
      .one();
    const lines = Number(row.lines);
    const nutrients = {} as Nutrients;
    const missing = {} as Record<keyof Nutrients, number>;
    for (const key of NUTRIENT_KEYS) {
      nutrients[key] = row[key] === null ? null : round(Number(row[key]));
      missing[key] = lines - Number(row[`n_${key}`]);
    }
    return { lines, nutrients, missing };
  }

  day(day: string): DayView {
    const rows = this.sql
      .exec('SELECT * FROM entries WHERE day = ? ORDER BY logged_at, id', day)
      .toArray();
    return { day, lines: rows.map(toLine), totals: this.totals(day), instanceId: this.instanceId };
  }

  add(line: NewLine): DayChange {
    const values = NUTRIENT_KEYS.map((key) => line.nutrients[key]);
    const row = this.sql
      .exec(
        `INSERT INTO entries (day, logged_at, name, brand, source, source_id, amount, quantity, unit, per100, ${NUTRIENT_KEYS.join(', ')}) VALUES (${Array(
          10 + NUTRIENT_KEYS.length
        )
          .fill('?')
          .join(', ')}) RETURNING id`,
        line.day,
        line.loggedAt,
        line.name,
        line.brand ?? null,
        line.source,
        line.sourceId ?? null,
        line.amount,
        line.quantity ?? null,
        line.unit ?? null,
        line.per100 ? JSON.stringify(line.per100) : null,
        ...values
      )
      .one();
    return { line: { id: Number(row.id), name: line.name }, days: [this.day(line.day)] };
  }

  change(id: number, changes: LineChanges): ChangeResult {
    const line = this.find(id);
    if (!line) return { status: 'missing' };
    if (changes.quantity !== undefined && !line.per100)
      return { status: 'refused', reason: 'owner-quantity' };
    if (changes.nutrients && line.per100) return { status: 'refused', reason: 'lookup-nutrients' };
    if (changes.quantity !== undefined && changes.amount === undefined)
      return { status: 'refused', reason: 'quantity-without-amount' };
    // A lookup line's numbers follow its quantity, so new words alone would leave the old numbers.
    if (changes.amount !== undefined && changes.quantity === undefined && line.per100)
      return { status: 'refused', reason: 'amount-without-quantity' };
    let nutrients = line.nutrients;
    if (changes.quantity !== undefined && line.per100)
      nutrients = scale(line.per100, changes.quantity);
    if (changes.nutrients) {
      const merged = { ...nutrients };
      for (const key of NUTRIENT_KEYS) {
        const given = changes.nutrients[key];
        if (given !== undefined) merged[key] = given;
      }
      nutrients = merged;
    }
    const day = changes.day ?? line.day;
    this.sql.exec(
      `UPDATE entries SET day = ?, amount = ?, quantity = ?, ${NUTRIENT_KEYS.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`,
      day,
      changes.amount ?? line.amount,
      changes.quantity ?? line.quantity,
      ...NUTRIENT_KEYS.map((key) => nutrients[key]),
      id
    );
    const days = day === line.day ? [line.day] : [line.day, day];
    return {
      status: 'changed',
      change: { line: { id, name: line.name }, days: days.map((d) => this.day(d)) },
    };
  }

  remove(id: number): DayChange | null {
    const line = this.find(id);
    if (!line) return null;
    this.sql.exec('DELETE FROM entries WHERE id = ?', id);
    return { line: { id, name: line.name }, days: [this.day(line.day)] };
  }

  /**
   * Sets the log to go back to a moment, or to an undo bookmark, at its next start. Returns the
   * bookmark that undoes the restore, and this copy's instanceId, so the caller can tell when a
   * new copy has started. It does not restart the object: the caller's own call would then fail.
   */
  async scheduleRestore(
    target: { at: number } | { bookmark: string }
  ): Promise<{ undo: string; instanceId: string }> {
    const bookmark =
      'at' in target ? await this.ctx.storage.getBookmarkForTime(target.at) : target.bookmark;
    const undo = await this.ctx.storage.onNextSessionRestoreBookmark(bookmark);
    return { undo, instanceId: this.instanceId };
  }

  /** Ends this copy so the next call starts a new one, which applies a scheduled restore. The call rejects. */
  restart(): void {
    this.ctx.abort('restore');
  }
}
