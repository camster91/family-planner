/**
 * Direct SQL for E2E specs, against the local D1 the E2E server uses.
 *
 * Specs arrange and assert rows through `POST /__e2e/d1`, which only exists in
 * the E2E server process (e2e/support/d1-bridge.cjs, loaded by
 * e2e/support/serve.mjs) and only answers loopback callers. The SQL runs on
 * the server's own D1 binding, so there is one SQLite writer and the app sees
 * every arranged row immediately.
 *
 * `db.query(sql, params)` keeps the `pg` shape the specs were written against
 * (`{ rows, rowCount }`, `$1` placeholders) and translates the few Postgres
 * forms the specs use into SQLite:
 *
 * - `$1` placeholders become `?1`;
 * - `col = ANY($1)` / `col = ANY($1::text[])` with an array parameter becomes
 *   `col IN (SELECT value FROM json_each(?1))`;
 * - `::text`, `::text[]`, `::int`, `::jsonb`, `::boolean`, `::timestamptz`
 *   casts are dropped;
 * - `now()` becomes the current time in Unix milliseconds (D1 stores every
 *   timestamp as integer milliseconds);
 * - `COALESCE(col, '{}') || <json>` (jsonb merge) becomes `json_patch(...)`;
 * - `col LIKE pattern` becomes string comparisons (D1 caps LIKE patterns at
 *   50 bytes), see `likeMatch`.
 *
 * Parameters follow the D1 storage conventions: a Date is sent as Unix
 * milliseconds, a boolean as 1/0, an object as JSON text. Results come back as
 * D1 stores them: timestamps are numbers and booleans are 0/1, so assertions
 * that read those columns compare numbers (see `ms()` and `bool()`).
 */
import { E2E_BASE_URL } from "./env";

export type Row = Record<string, unknown>;
export type QueryResult<R> = { rows: R[]; rowCount: number };
export type Statement = { sql: string; params?: readonly unknown[] };

export interface E2EDb {
  query<R extends Row = Row>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<R>>;
  /** Several statements as one atomic D1 batch. */
  batch(statements: readonly Statement[]): Promise<QueryResult<Row>[]>;
}

const NOW_MS = "CAST(unixepoch('subsec') * 1000 AS INTEGER)";

function sqliteValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

/**
 * `operand LIKE pattern` without SQLite's LIKE, for the pattern shapes the
 * specs use: `exact`, `prefix%`, `%suffix` and `%middle%`. Matching is
 * case-sensitive and `_` is literal, like the ids and names specs match on
 * (Postgres LIKE is case-sensitive too). The pattern may be a parameter, a
 * literal or a `json_each` value.
 */
function likeMatch(operand: string, pattern: string): string {
  const core = `trim(${pattern}, '%')`;
  return `(CASE
    WHEN substr(${pattern}, 1, 1) = '%' AND substr(${pattern}, -1) = '%'
      THEN instr(${operand}, ${core}) > 0
    WHEN substr(${pattern}, 1, 1) = '%'
      THEN substr(${operand}, -length(${core})) = ${core}
    WHEN substr(${pattern}, -1) = '%'
      THEN substr(${operand}, 1, length(${core})) = ${core}
    ELSE ${operand} = ${pattern} END)`;
}

/** Translate one pg-style statement into D1 SQL and parameters. */
export function toSqlite(
  sql: string,
  params: readonly unknown[] = [],
): { sql: string; params: unknown[] } {
  let text = sql;
  // Array membership: = ANY($n) -> IN (json_each), != ALL / <> ALL($n) -> NOT IN.
  text = text.replace(
    /=\s*ANY\s*\(\s*\$(\d+)(?:::[a-z]+\[\])?\s*\)/gi,
    (_m, n) => ` IN (SELECT value FROM json_each(?${n}))`,
  );
  text = text.replace(
    /(?:<>|!=)\s*ALL\s*\(\s*\$(\d+)(?:::[a-z]+\[\])?\s*\)/gi,
    (_m, n) => ` NOT IN (SELECT value FROM json_each(?${n}))`,
  );
  // jsonb merge on a possibly-null column.
  text = text.replace(
    /COALESCE\(\s*([\w"]+)\s*,\s*'\{\}'(?:::jsonb)?\s*\)\s*\|\|\s*('(?:[^']|'')*'(?:::jsonb)?|\$\d+(?:::jsonb)?)/gi,
    (_m, column, patch) => `json_patch(COALESCE(${column}, '{}'), ${patch})`,
  );
  text = text.replace(
    /::(?:text\[\]|int\[\]|text|integer|int|bigint|jsonb|json|boolean|timestamptz|timestamp)\b/gi,
    "",
  );
  text = text.replace(/\bnow\(\)/gi, NOW_MS);
  // D1 refuses LIKE patterns over 50 bytes, and run-scoped names are longer.
  text = text.replace(
    /(\$\d+|(?:"\w+"|\b\w+)(?:\.(?:"\w+"|\w+))?)\s+(NOT\s+)?LIKE\s+(\$\d+|'(?:[^']|'')*'|\w+\.value)/gi,
    (_m, operand, not, pattern) =>
      `${not ? "NOT " : ""}${likeMatch(operand, pattern)}`,
  );
  text = text.replace(/\$(\d+)/g, "?$1");
  return { sql: text, params: params.map(sqliteValue) };
}

/**
 * The E2E replacement for the Postgres fixture guard: specs only ever write
 * through a loopback E2E server, whose D1 state serve.mjs created for this run.
 */
export function assertLocalE2ETarget(): { host: string } {
  const host = new URL(E2E_BASE_URL).hostname;
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) {
    throw new Error(
      `E2E direct SQL refused: ${E2E_BASE_URL} is not a loopback E2E server`,
    );
  }
  return { host };
}

async function send(
  statements: readonly Statement[],
): Promise<QueryResult<Row>[]> {
  assertLocalE2ETarget();
  const body = {
    statements: statements.map((s) => toSqlite(s.sql, s.params)),
  };
  const response = await fetch(`${E2E_BASE_URL}/__e2e/d1`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(
      `E2E D1 bridge ${response.status}: ${text}\n${body.statements
        .map((s) => s.sql)
        .join(";\n")}`,
    );
  }
  // rowCount follows pg: rows returned for SELECT/RETURNING, otherwise the
  // statement's own changes() (never rows touched by triggers).
  const out = JSON.parse(text) as { results: Row[]; rowCount: number }[];
  return out.map((r) => ({ rows: r.results, rowCount: r.rowCount }));
}

export const db: E2EDb = {
  async query<R extends Row = Row>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<QueryResult<R>> {
    const [result] = await send([{ sql, params }]);
    return result as QueryResult<R>;
  },
  batch: send,
};

/** Kept for the specs' `withDb(async (db) => ...)` call shape. */
export async function withDb<T>(fn: (client: E2EDb) => Promise<T>): Promise<T> {
  return fn(db);
}

/** A D1 timestamp (Unix ms) or null, as a Date. */
export function ms(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(Number(value));
}

/** A D1 boolean (0/1) or null, as a boolean. */
export function bool(value: unknown): boolean | null {
  return value === null || value === undefined ? null : Boolean(Number(value));
}
