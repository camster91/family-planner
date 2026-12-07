/**
 * Offline "mark done" on the kid home (#162, OFFLINE_SYNC.md "chore.complete").
 *
 * Modelled on the aisles offline tick. A spec-owned Family A chore for the
 * child (`fx_e2e_kid_offline_*`, inserted afresh before each test and deleted
 * after the file, so every baseline is unchanged). Covers: a tick while offline
 * shows "Saved, will sync", then syncs once when the connection returns (one
 * completion, one stored receipt); a tick queued before the chore was done and
 * undone elsewhere is refused on replay, the chore comes back and the child is
 * told briefly. The fixture guard refuses production-like databases.
 */
import type { Page, TestInfo } from "@playwright/test";
import pg from "pg";
import { FIXTURE_IDS } from "../src/lib/fixtures/dataset";
import { assertFixtureTargetAllowed } from "../src/lib/fixtures/guard";
import { E2E_ANCHOR, authFile } from "./support/env";
import { goOffline, goOnline } from "./support/network";
import { expect, test } from "./support/test";

const A = FIXTURE_IDS.familyA;
/** A data-path journey: two representative sizes are enough. */
const PROJECTS = ["phone-390x844", "desktop-1366x768"];
const CHORE = "fx_e2e_kid_offline_chore";
const TITLE = "E2E offline feed the fish";

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  assertFixtureTargetAllowed(process.env);
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

async function removeSpecRows(db: pg.Client) {
  await db.query(`DELETE FROM "Chore" WHERE id = $1`, [CHORE]);
  await db.query(
    `DELETE FROM "Activity" WHERE family_id = $1 AND title LIKE $2`,
    [A.family, `%${TITLE}%`],
  );
  await db.query(
    `DELETE FROM "IdempotencyRecord" WHERE user_id = $1 AND action = 'chore.complete'`,
    [A.child],
  );
}

async function insertSpecRows(db: pg.Client) {
  const today = new Date(
    Date.UTC(
      E2E_ANCHOR.getUTCFullYear(),
      E2E_ANCHOR.getUTCMonth(),
      E2E_ANCHOR.getUTCDate(),
    ),
  );
  await db.query(
    `INSERT INTO "Chore" (id, family_id, title, points, assigned_to, due_date,
       status, frequency, difficulty, created_by, created_at)
     VALUES ($1, $2, $3, 10, $4, $5, 'pending', 'once', 'easy', $6, $7)`,
    [CHORE, A.family, TITLE, A.child, today, A.parent, E2E_ANCHOR],
  );
}

const choreState = () =>
  withDb(async (db) => {
    const { rows } = await db.query(
      `SELECT status FROM "Chore" WHERE id = $1`,
      [CHORE],
    );
    const receipts = await db.query(
      `SELECT count(*)::int AS n FROM "IdempotencyRecord" WHERE user_id = $1 AND action = 'chore.complete'`,
      [A.child],
    );
    const activity = await db.query(
      `SELECT count(*)::int AS n FROM "Activity" WHERE family_id = $1 AND type = 'chore_completed' AND title LIKE $2`,
      [A.family, `%${TITLE}%`],
    );
    return {
      status: rows[0]?.status as string | undefined,
      receipts: receipts.rows[0].n as number,
      completions: activity.rows[0].n as number,
    };
  });

function onlyOnSomeProjects(testInfo: TestInfo) {
  test.skip(
    !PROJECTS.includes(testInfo.project.name),
    "offline chore journey runs on two representative projects",
  );
}

const mission = (page: Page) =>
  page.locator(`[data-testid="kid-mission"][data-chore-id="${CHORE}"]`);

async function openKidHome(page: Page) {
  await page.goto("/dashboard");
  await expect(mission(page)).toBeVisible();
  // The queue confirms its owner while online; let that settle first.
  await page.waitForLoadState("networkidle");
}

test.use({ storageState: authFile("childA") });

test.beforeEach(async ({}, testInfo) => {
  onlyOnSomeProjects(testInfo);
  await withDb(async (db) => {
    await removeSpecRows(db);
    await insertSpecRows(db);
  });
});

test.afterAll(async () => {
  await withDb(removeSpecRows);
});

test.describe("kid home: offline mark done", () => {
  test("an offline tick says 'Saved, will sync' and syncs once when back online", async ({
    page,
  }) => {
    await openKidHome(page);
    await goOffline(page);
    await mission(page)
      .getByRole("button", { name: new RegExp(TITLE) })
      .click();
    await expect(mission(page)).toHaveAttribute("data-sync-state", "pending");
    await expect(mission(page)).toContainText("Saved, will sync");
    await expect(page.getByTestId("undo-toast")).toContainText(
      "Saved on this device",
    );
    expect((await choreState()).status).toBe("pending");

    await goOnline(page);
    await expect
      .poll(async () => (await choreState()).status, { timeout: 20_000 })
      .toBe("completed");
    await expect(page.getByText("Saved, will sync")).toHaveCount(0, {
      timeout: 20_000,
    });
    expect(await choreState()).toEqual({
      status: "completed",
      receipts: 1,
      completions: 1,
    });
  });

  test("a tick queued before the chore was done and undone elsewhere is refused and comes back", async ({
    page,
  }) => {
    await openKidHome(page);
    await goOffline(page);
    await mission(page)
      .getByRole("button", { name: new RegExp(TITLE) })
      .click();
    await expect(mission(page)).toHaveAttribute("data-sync-state", "pending");

    // Meanwhile a parent marks it done and undoes it: its completion epoch
    // moves on (the Chore trigger), so the queued tick is stale.
    await withDb(async (db) => {
      await db.query(
        `UPDATE "Chore" SET status = 'completed', completed_at = now() WHERE id = $1`,
        [CHORE],
      );
      await db.query(
        `UPDATE "Chore" SET status = 'pending', completed_at = NULL WHERE id = $1`,
        [CHORE],
      );
    });

    await goOnline(page);
    await expect(page.getByText(`“${TITLE}” was not marked done`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByText(
        "It changed while you were offline. Check it and tap again.",
      ),
    ).toBeVisible();
    await expect(mission(page)).not.toHaveAttribute(
      "data-sync-state",
      "pending",
    );
    await expect(
      mission(page).getByRole("button", { name: new RegExp(TITLE) }),
    ).toBeEnabled();
    expect(await choreState()).toEqual({
      status: "pending",
      receipts: 0,
      completions: 0,
    });
  });
});
