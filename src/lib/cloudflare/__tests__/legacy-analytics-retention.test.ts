// Cron retention for legacy page-visit rows on real SQLite: every household's
// rows past 90 days go, newer rows and real household activity stay.
type SqliteStatement = {
  all: (...values: unknown[]) => unknown[];
  run: (...values: unknown[]) => { changes: number | bigint };
};
type Sqlite = {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
};
// node:sqlite has no types in this repo's @types/node.
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => Sqlite;
};
import type { D1Store, SqlValue } from "@/lib/cloudflare/database";
import { pruneAllD1LegacyAnalytics } from "../legacy-analytics";
import { LEGACY_ANALYTICS_RETENTION_MS } from "@/lib/legacy-analytics";

function d1(db: Sqlite): Pick<D1Store, "prepare"> {
  return {
    prepare: (sql: string) => {
      let values: SqlValue[] = [];
      const statement = {
        bind: (...v: SqlValue[]) => {
          values = v;
          return statement;
        },
        run: async () => ({
          success: true,
          meta: { changes: Number(db.prepare(sql).run(...values).changes) },
        }),
      };
      return statement as unknown as ReturnType<D1Store["prepare"]>;
    },
  };
}

describe("pruneAllD1LegacyAnalytics", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const old = now.getTime() - LEGACY_ANALYTICS_RETENTION_MS - 1;
  const recent = now.getTime() - LEGACY_ANALYTICS_RETENTION_MS + 60_000;

  function seed() {
    const db = new DatabaseSync(":memory:");
    db.exec(
      'CREATE TABLE "Activity" (id TEXT PRIMARY KEY, family_id TEXT NOT NULL, type TEXT NOT NULL, created_at INTEGER NOT NULL)',
    );
    const rows: Array<[string, string, string, number]> = [
      ["a-old-view", "fam-a", "event_page_view", old],
      ["b-old-click", "fam-b", "event_cta_click", old],
      ["a-new-view", "fam-a", "event_page_view", recent],
      ["a-old-created", "fam-a", "event_created", old],
      ["b-old-imported", "fam-b", "events_imported", old],
      ["b-old-chore", "fam-b", "chore_completed", old],
    ];
    const insert = db.prepare(
      'INSERT INTO "Activity" (id, family_id, type, created_at) VALUES (?, ?, ?, ?)',
    );
    for (const row of rows) insert.run(...row);
    return db;
  }

  it("deletes old legacy rows in every household and nothing else", async () => {
    const db = seed();
    await expect(pruneAllD1LegacyAnalytics(d1(db), now)).resolves.toBe(2);
    const left = (
      db.prepare('SELECT id FROM "Activity" ORDER BY id').all() as Array<{ id: string }>
    ).map((row) => row.id);
    expect(left).toEqual([
      "a-new-view",
      "a-old-created",
      "b-old-chore",
      "b-old-imported",
    ]);
  });

  it("is idempotent", async () => {
    const db = seed();
    await pruneAllD1LegacyAnalytics(d1(db), now);
    await expect(pruneAllD1LegacyAnalytics(d1(db), now)).resolves.toBe(0);
  });
});
