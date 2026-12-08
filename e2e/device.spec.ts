/**
 * Shared tablet (#241; contract docs/architecture/SHARED_DEVICE.md).
 *
 * The E2E server runs with SHARED_DEVICE_ENABLED=1 (playwright.config.ts).
 * In each test the default `page` is the tablet (no person session) and a
 * second browser context is the Family A parent's phone.
 *
 * Covers: pairing through the settings dialog while the tablet claims the
 * code (§5), the board on /device/today from the device DTO, no person
 * email/age/XP or prohibited canary in the HTML, RSC payload or API JSON
 * (§14.1 items 2-3), parent mode with a tablet PIN set in Settings, banner,
 * "Done", hide and reload (§14.5 items 35-36), removal from settings purging
 * the tablet on its next refresh (§14.3 item 23), removal from the tablet,
 * invalid and cancelled pairings, teens/children never reaching device
 * management, axe scans and visual baselines.
 *
 * Every device, pairing, PIN, audit and `device-*` rate-limit row is reset
 * before each test; parent-only canaries (ids `fx_e2e_device_*`) are inserted
 * before the tests and removed afterwards. Direct SQL only reaches the
 * loopback E2E server's local D1.
 */
import AxeBuilder from "@axe-core/playwright";
import {
  checkGroceryControls,
  groceryText,
} from "./support/grocery-localization";
import type { Browser, BrowserContext, Page, TestInfo } from "@playwright/test";
import { bool, type E2EDb, withDb } from "./support/db";
import {
  FIXTURE_EMAILS,
  FIXTURE_IDS,
  FIXTURE_PASSWORD,
} from "../src/lib/fixtures/dataset";
import { E2E_ANCHOR, authFile } from "./support/env";
import { browserFetch, expect, test } from "./support/test";

const A = FIXTURE_IDS.familyA;
const FAMILIES = [
  FIXTURE_IDS.familyA.family,
  FIXTURE_IDS.familyB.family,
  FIXTURE_IDS.familyEmpty.family,
];
const PARENT_NAME = "Avery Fixture-A";
/** The shared tablet shows first names only (owner decision 2026-11-19). */
const PARENT_FIRST = "Avery";
const PIN = "246810";
const TABLET_PROJECTS = [
  "fridge-landscape-1280x800",
  "tablet-portrait-800x1280",
];

const IDS = {
  transaction: "fx_e2e_device_txn",
  message: "fx_e2e_device_msg",
  medication: "fx_e2e_device_med",
};

/** Must never reach a device page, its RSC payload or the device API. */
const CANARIES = [
  "DEVICE-CANARY-BUDGET",
  "DEVICE-CANARY-PRIVATE-MESSAGE",
  "DEVICE-CANARY-MEDICATION",
  "DEVICE-CANARY-MEDICAL-NOTE",
  // Fixture event locations (one is a street address).
  "123 Example Street",
  "Fixture Elementary",
  // Every fixture email.
  ...Object.values(FIXTURE_EMAILS).flatMap((f) => Object.values(f)),
  "example.test",
];

/** Person-profile keys that must not be serialised for a device. */
const PROHIBITED_KEYS = [
  '"email"',
  '"age"',
  '"avatar_url"',
  '"xp"',
  '"level"',
  '"streak"',
  '"best_streak"',
  '"family_id"',
];

async function resetDeviceState(db: E2EDb) {
  // HouseholdDevice cascades to DeviceSession.
  await db.query(`DELETE FROM "HouseholdDevice" WHERE family_id = ANY($1)`, [
    FAMILIES,
  ]);
  await db.query(`DELETE FROM "DevicePairing" WHERE family_id = ANY($1)`, [
    FAMILIES,
  ]);
  await db.query(`DELETE FROM "DeviceAuditEvent" WHERE family_id = ANY($1)`, [
    FAMILIES,
  ]);
  await db.query(`DELETE FROM "ParentElevationPin" WHERE family_id = ANY($1)`, [
    FAMILIES,
  ]);
  await db.query(`DELETE FROM "RateLimitEntry" WHERE key LIKE 'device-%'`);
  // The pairing question can turn tablet writes on (2026-11-19); start each
  // test from the stored default.
  await db.query(
    `UPDATE "Family" SET device_writes_enabled = false WHERE id = ANY($1)`,
    [FAMILIES],
  );
}

async function removeCanaries(db: E2EDb) {
  await db.query(`DELETE FROM "Transaction" WHERE id = $1`, [IDS.transaction]);
  await db.query(`DELETE FROM "Message" WHERE id = $1`, [IDS.message]);
  await db.query(`DELETE FROM "Medication" WHERE id = $1`, [IDS.medication]);
}

test.beforeAll(async () => {
  await withDb(async (db) => {
    await removeCanaries(db);
    const now = new Date();
    await db.query(
      `INSERT INTO "Transaction" (id, family_id, user_id, amount, type, description, date, created_at, updated_at)
       VALUES ($1, $2, $3, 4321.09, 'expense', 'DEVICE-CANARY-BUDGET', $4, $5, $5)`,
      [IDS.transaction, A.family, A.parent, E2E_ANCHOR, now],
    );
    await db.query(
      `INSERT INTO "Message" (id, family_id, sender_id, content, attachments, read_by, created_at)
       VALUES ($1, $2, $3, 'DEVICE-CANARY-PRIVATE-MESSAGE', '[]', '[]', $4)`,
      [IDS.message, A.family, A.parent, now],
    );
    await db.query(
      `INSERT INTO "Medication" (id, family_id, person_id, name, dosage, schedule, notes, created_by, created_at, updated_at)
       VALUES ($1, $2, $3, 'DEVICE-CANARY-MEDICATION', '5 ml', 'daily', 'DEVICE-CANARY-MEDICAL-NOTE', $4, $5, $5)`,
      [IDS.medication, A.family, A.child, A.parent, now],
    );
  });
});

test.afterAll(async () => {
  await withDb(async (db) => {
    await removeCanaries(db);
    await resetDeviceState(db);
  });
});

test.beforeEach(async () => {
  await withDb(resetDeviceState);
});

// ---------------------------------------------------------------------------
// Helpers

/** A second browser context with the same project settings (viewport, zone, client address). */
async function openContext(
  browser: Browser,
  testInfo: TestInfo,
  storageState?: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const use = testInfo.project.use;
  const context = await browser.newContext({
    baseURL: use.baseURL,
    viewport: use.viewport,
    deviceScaleFactor: use.deviceScaleFactor,
    hasTouch: use.hasTouch,
    isMobile: use.isMobile,
    locale: use.locale,
    timezoneId: use.timezoneId,
    colorScheme: "light",
    reducedMotion: "reduce",
    extraHTTPHeaders: use.extraHTTPHeaders,
    storageState,
  });
  const page = await context.newPage();
  await page.clock.install({ time: E2E_ANCHOR });
  return { context, page };
}

/** Same-origin JSON request from inside the page, with the CSRF header (any method). */
async function send(
  page: Page,
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return page.evaluate(
    async ({ m, p, b, h }) => {
      const csrf =
        document.cookie
          .split("; ")
          .find((c) => c.startsWith("csrf_token="))
          ?.slice("csrf_token=".length) ?? "";
      const res = await fetch(p, {
        method: m,
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf,
          ...h,
        },
        body: b === undefined ? undefined : JSON.stringify(b),
      });
      return { status: res.status, body: await res.text() };
    },
    { m: method, p: path, b: body, h: headers },
  );
}

const region = (page: Page, name: string) => page.getByTestId(`region-${name}`);

/** PAIRING_POLL_MS in src/lib/device-client.ts. */
const PAIRING_POLL_MS = 3_000;

/**
 * Both sides of pairing poll every PAIRING_POLL_MS on the page clock. Once
 * the server state a poll waits for is in place, pass one interval on that
 * page's pinned clock so the next poll runs now instead of up to three real
 * seconds later. The poll itself, and what it renders, is unchanged.
 */
async function runPairingPoll(page: Page) {
  await page.clock.runFor(PAIRING_POLL_MS);
}

/** Wait for the parent's confirm POST to be answered. */
function confirmAnswered(parent: Page) {
  return parent.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /\/api\/family\/devices\/pairings\/[^/]+\/confirm$/.test(
        new URL(response.url()).pathname,
      ),
  );
}

async function expectBoard(tablet: Page) {
  await expect(tablet).toHaveURL(/\/device\/today$/);
  await expect(region(tablet, "today")).toBeVisible();
  await expect(region(tablet, "today")).toContainText("Dentist (Casey)");
  await expect(region(tablet, "groceries")).toContainText("Milk");
}

/**
 * Pair through the real UI on both sides (parent dialog + tablet screen).
 * The phone asks "Let everyone tick chores and add groceries on this
 * tablet?" with Yes preselected (owner decision 2026-11-19); these tests
 * answer View only unless they ask for Yes, so Family A's stored switch
 * stays as each test expects.
 */
async function pairViaUi(
  parent: Page,
  tablet: Page,
  label: string,
  tapping: "yes" | "viewOnly" = "viewOnly",
) {
  await parent.goto("/dashboard/settings/devices");
  await parent.getByRole("button", { name: "Pair a tablet" }).click();
  const dialog = parent.getByTestId("pair-dialog");
  await dialog.getByLabel("Tablet name").fill(label);
  await dialog.getByRole("button", { name: "Get a code" }).click();
  const code = (await dialog.getByTestId("pairing-code").innerText()).trim();
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  await expect(dialog.getByTestId("pairing-expiry")).toContainText(
    "Expires in",
  );

  await tablet.goto("/device/pair");
  // Lower case with a space instead of the dash: normalised on input.
  const input = tablet.getByLabel("Pairing code");
  await input.fill(code.toLowerCase().replace("-", " "));
  await expect(input).toHaveValue(code);
  await tablet.getByRole("button", { name: "Connect" }).click();
  const digits = (
    await tablet.getByTestId("confirm-digits").innerText()
  ).trim();
  expect(digits).toMatch(/^\d{4}$/);
  await expect(
    tablet.getByRole("status").filter({ hasText: "Waiting for a parent" }),
  ).toBeVisible();

  // The parent's dialog polls and switches to the confirmation step.
  await runPairingPoll(parent);
  const digitsInput = dialog.getByLabel("Number on the tablet");
  await expect(digitsInput).toBeVisible({ timeout: 15_000 });
  await digitsInput.fill(digits);
  const tappingChoice = dialog.getByRole("group", {
    name: "Let everyone tick chores and add groceries on this tablet?",
  });
  await expect(
    tappingChoice.getByRole("radio", { name: /Yes \(recommended\)/ }),
  ).toBeChecked();
  if (tapping === "viewOnly")
    await tappingChoice.getByRole("radio", { name: /View only/ }).check();
  const confirmed = confirmAnswered(parent);
  await dialog.getByRole("button", { name: "Connect tablet" }).click();
  expect((await confirmed).status()).toBe(200);

  // The tablet polls, gets its cookies and opens the board.
  await runPairingPoll(tablet);
  await expect(tablet).toHaveURL(/\/device\/today$/, { timeout: 20_000 });
  // The parent's dialog polls again and sees the paired tablet.
  await runPairingPoll(parent);
  await expect(dialog.getByText(`${label} is connected`)).toBeVisible({
    timeout: 15_000,
  });
  await expect(dialog.getByTestId("pair-writes-outcome")).toContainText(
    tapping === "yes" ? "Tapping is on." : "view only",
  );
  await dialog.getByRole("button", { name: "Done" }).click();
}

/** Fast pairing through the same public/parent APIs (for tests about later states). */
async function pairViaApi(
  parent: Page,
  tablet: Page,
  label = "Kitchen tablet",
) {
  await parent.goto("/dashboard/settings/devices");
  const created = await send(parent, "POST", "/api/family/devices/pairings", {
    label,
  });
  expect(created.status, created.body).toBe(201);
  const { pairingId, code } = JSON.parse(created.body);

  await tablet.goto("/device/pair");
  const claim = await send(tablet, "POST", "/api/device/pair/claim", {
    code,
    platform: "web",
    appVersion: "web",
  });
  expect(claim.status, claim.body).toBe(200);
  const { claimToken, confirmDigits } = JSON.parse(claim.body);

  const confirm = await send(
    parent,
    "POST",
    `/api/family/devices/pairings/${pairingId}/confirm`,
    { digits: confirmDigits },
  );
  expect(confirm.status, confirm.body).toBe(200);

  const status = await send(tablet, "POST", "/api/device/pair/status", {
    claimToken,
  });
  expect(status.status, status.body).toBe(200);
  expect(JSON.parse(status.body).status).toBe("paired");

  await tablet.goto("/device/today");
  await expectBoard(tablet);
}

async function setPinViaSettings(parent: Page, pin: string) {
  await parent.goto("/dashboard/settings");
  // Tablet management is in the parent-only Family tab of compact Settings.
  await parent.getByRole("button", { name: "Family", exact: true }).click();
  const row = parent.getByTestId("tablet-pin");
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /Set PIN|Change PIN/ }).click();
  const dialog = parent.getByTestId("pin-dialog");
  await dialog.getByLabel("New 6-digit PIN").fill(pin);
  await dialog.getByLabel("Confirm PIN").fill(pin);
  await dialog.getByLabel("Current password").fill(FIXTURE_PASSWORD);
  await dialog.getByRole("button", { name: "Save PIN" }).click();
}

async function elevate(tablet: Page) {
  await tablet.getByRole("button", { name: "Parent", exact: true }).click();
  const sheet = tablet.getByTestId("elevation-sheet");
  await sheet.getByRole("button", { name: PARENT_FIRST, exact: true }).click();
  const pad = sheet.getByRole("group", {
    name: `Tablet PIN pad for ${PARENT_FIRST}`,
  });
  for (const digit of PIN) {
    await pad.getByRole("button", { name: digit, exact: true }).click();
  }
  await expect(tablet.getByTestId("elevated-banner")).toBeVisible();
  await expect(sheet).toBeHidden();
}

/** Parent mode with whichever credential the fixture parent has (PIN or password). */
async function elevateWithPassword(tablet: Page) {
  await tablet.getByRole("button", { name: "Parent", exact: true }).click();
  const sheet = tablet.getByTestId("elevation-sheet");
  await sheet.getByRole("button", { name: PARENT_FIRST, exact: true }).click();
  const usePassword = sheet.getByRole("button", {
    name: "Use password instead",
  });
  if (await usePassword.isVisible()) await usePassword.click();
  await sheet.getByLabel(`Password for ${PARENT_FIRST}`).fill(FIXTURE_PASSWORD);
  await sheet.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(tablet.getByTestId("elevated-banner")).toBeVisible();
}

async function storageDump(page: Page): Promise<string> {
  return page.evaluate(() =>
    JSON.stringify({
      local: Object.entries(localStorage),
      session: Object.entries(sessionStorage),
    }),
  );
}

async function axeScan(
  page: Page,
  testInfo: TestInfo,
  label: string,
  include?: string,
) {
  let builder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .exclude("next-route-announcer");
  // Scope to this change's UI on pages that also hold older, unrelated sections.
  if (include) builder = builder.include(include);
  const results = await builder.analyze();
  await testInfo.attach(`axe-${label.replace(/\W+/g, "_")}.json`, {
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });
  const blocking = results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({
      rule: v.id,
      nodes: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
    }));
  expect(blocking, `serious/critical axe violations on ${label}`).toEqual([]);
}

function expectClean(body: string, where: string) {
  for (const canary of CANARIES) {
    expect(body, `"${canary}" leaked into ${where}`).not.toContain(canary);
  }
  for (const key of PROHIBITED_KEYS) {
    expect(body, `${key} serialised into ${where}`).not.toContain(key);
  }
}

// ---------------------------------------------------------------------------

test.describe("Shared tablet", () => {
  test("cached shared plan survives a DTO outage, stays private and reconnects", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    test.skip(
      ![...TABLET_PROJECTS, "phone-390x844"].includes(testInfo.project.name),
      "Cached shared views cover phone and tablet layouts",
    );
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await withDb((db) =>
        db.query(
          'UPDATE "Family" SET device_writes_enabled = true WHERE id = $1',
          [A.family],
        ),
      );
      await pairViaApi(parent.page, tablet);
      await expect
        .poll(() =>
          tablet.evaluate(() => {
            const id = localStorage.getItem("fp-device:v1:device-id");
            return id
              ? localStorage.getItem(`fp-device:v1:${id}:today`) !== null
              : false;
          }),
        )
        .toBe(true);
      expectClean(await storageDump(tablet), "persistent shared snapshot");
      await tablet.evaluate(() => {
        const id = localStorage.getItem("fp-device:v1:device-id")!;
        const key = `fp-device:v1:${id}:today`;
        const snapshot = JSON.parse(localStorage.getItem(key)!);
        snapshot.savedAt = Date.now() - 3 * 60 * 60 * 1000;
        snapshot.board.generatedAt = new Date(snapshot.savedAt).toISOString();
        localStorage.setItem(key, JSON.stringify(snapshot));
      });
      // Only DTO requests are unreachable. The application shell still loads;
      // this is browser snapshot restoration, not native offline cold-start proof.
      await tablet.route("**/api/device/**", (route) =>
        route.abort("connectionrefused"),
      );
      await tablet.reload();
      await expect(tablet.getByTestId("device-cached-plan")).toBeVisible();
      await expect(
        tablet.getByText("Updated 3 hours ago", { exact: true }),
      ).toBeVisible();
      await expect(
        tablet.getByRole("button", { name: "Parent", exact: true }),
      ).toBeDisabled();
      await expect(
        tablet.getByRole("button", { name: "Add to list", exact: true }),
      ).toHaveCount(0);
      expectClean(await storageDump(tablet), "restored snapshot");
      await axeScan(tablet, testInfo, "cached shared plan");
      await testInfo.attach("device-cached-plan", {
        body: await tablet.screenshot(),
        contentType: "image/png",
      });
      await tablet.unroute("**/api/device/**");
      // An always-visible tablet receives no online event when only the API
      // recovers. Its unchanged version poll must leave passive cached mode.
      await tablet.clock.fastForward(25000);
      await expect(tablet.getByTestId("device-cached-plan")).toHaveCount(0);
      await expect(
        tablet.getByRole("button", { name: "Parent", exact: true }),
      ).toBeEnabled();
      await expect(
        tablet.getByRole("button", { name: "Add to list", exact: true }),
      ).toBeVisible();
    } finally {
      await tablet.unroute("**/api/device/**");
      await withDb((db) =>
        db.query(
          'UPDATE "Family" SET device_writes_enabled = false WHERE id = $1',
          [A.family],
        ),
      );
      await parent.context.close();
    }
  });

  test("cached shared plan expires and revocation purges it after reconnect", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    test.skip(
      ![...TABLET_PROJECTS, "phone-390x844"].includes(testInfo.project.name),
      "Cached shared views cover phone and tablet layouts",
    );
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await pairViaApi(parent.page, tablet);
      await expect
        .poll(() =>
          tablet.evaluate(() => {
            const id = localStorage.getItem("fp-device:v1:device-id");
            return id
              ? localStorage.getItem(`fp-device:v1:${id}:today`) !== null
              : false;
          }),
        )
        .toBe(true);
      await tablet.evaluate(() => {
        const id = localStorage.getItem("fp-device:v1:device-id")!;
        const key = `fp-device:v1:${id}:today`;
        const snapshot = JSON.parse(localStorage.getItem(key)!);
        snapshot.savedAt = Date.now() - 24 * 60 * 60 * 1000 + 60000;
        snapshot.board.generatedAt = new Date(snapshot.savedAt).toISOString();
        localStorage.setItem(key, JSON.stringify(snapshot));
      });
      await tablet.route("**/api/device/**", (route) =>
        route.abort("connectionrefused"),
      );
      await tablet.reload();
      await expect(tablet.getByTestId("device-cached-plan")).toBeVisible();
      await tablet.clock.fastForward(60000);
      await expect(
        tablet
          .getByRole("alert")
          .filter({ hasText: "Reconnect to see today's plan." }),
      ).toHaveText("Reconnect to see today's plan.");
      await expect(tablet.getByTestId("device-cached-plan")).toHaveCount(0);
      await expect(tablet.getByTestId("today-board")).toHaveCount(0);
      await axeScan(tablet, testInfo, "expired shared plan");
      await testInfo.attach("device-cache-expired", {
        body: await tablet.screenshot(),
        contentType: "image/png",
      });
      await tablet.unroute("**/api/device/**");
      await tablet
        .getByRole("button", { name: "Try again", exact: true })
        .click();
      await expectBoard(tablet);
      await parent.page.goto("/dashboard/settings/devices");
      const row = parent.page.getByTestId("device-row");
      await row.getByRole("button", { name: "Remove tablet" }).click();
      await parent.page
        .getByTestId("remove-device")
        .getByRole("button", { name: "Remove tablet" })
        .click();
      await expect(row).toHaveAttribute("data-status", "removed");
      await tablet.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(tablet).toHaveURL(/\/device\/removed$/);
      expect(await storageDump(tablet)).not.toContain("fp-device:v1:");
    } finally {
      await tablet.unroute("**/api/device/**");
      await parent.context.close();
    }
  });

  test("grocery quick add survives offline restart and flapping without duplicates", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    test.skip(
      ![...TABLET_PROJECTS, "phone-390x844"].includes(testInfo.project.name),
      "Capture supported tablet and phone layouts",
    );
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    const listId = "fx_e2e_device_empty_grocery";
    const content = "Device quick-add fixture";
    const keys: string[] = [];
    let releaseReply!: () => void;
    const replyHeld = new Promise<void>((resolve) => {
      releaseReply = resolve;
    });
    try {
      await withDb(async (db) => {
        await db.query('DELETE FROM "List" WHERE id = $1', [listId]);
        await db.query(
          'INSERT INTO "List" (id, family_id, name, type, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, NOW(), NOW())',
          [listId, A.family, "Empty grocery list", "grocery", A.parent],
        );
      });
      await parent.page.goto("/dashboard/today");
      const enabled = await send(
        parent.page,
        "PATCH",
        "/api/family/board-settings",
        { deviceWrites: { enabled: true } },
      );
      expect(enabled.status, enabled.body).toBe(200);
      await pairViaApi(parent.page, tablet);
      await tablet
        .getByRole("button", { name: "Add to list", exact: true })
        .click();
      await tablet
        .getByTestId("who-is-this")
        .getByRole("button", { name: PARENT_FIRST, exact: true })
        .click();
      const dialog = tablet.getByTestId("device-grocery-add");
      await dialog.getByLabel("Grocery list").selectOption(listId);
      await dialog.getByLabel("Item", { exact: true }).fill(content);
      await axeScan(tablet, testInfo, "device grocery capture");
      await tablet.screenshot({
        path: testInfo.outputPath("grocery-add-form.png"),
        fullPage: true,
        animations: "disabled",
      });
      await testInfo.attach("device-grocery-capture", {
        body: await tablet.screenshot(),
        contentType: "image/png",
      });
      await tablet.route(
        `**/api/device/lists/${listId}/items`,
        async (route) => {
          keys.push(route.request().headers()["idempotency-key"]);
          if (keys.length === 1) {
            const response = await route.fetch();
            expect(response.status()).toBe(201);
            await replyHeld;
            await route.abort("failed");
          } else await route.continue();
        },
      );
      await dialog
        .getByRole("button", { name: "Add item", exact: true })
        .click();
      await expect(dialog).not.toBeVisible();
      const queuedAdd = tablet.getByTestId("queued-grocery-add");
      await expect(queuedAdd).toContainText("Adding…");
      await expect(queuedAdd.getByRole("button")).toHaveCount(0);
      await tablet.keyboard.press("Escape");
      await expect(queuedAdd).toBeVisible();
      releaseReply();
      await expect(queuedAdd).toContainText("Waiting to add when connected.");
      await queuedAdd
        .getByRole("button", { name: "Try now", exact: true })
        .click();
      await expect(
        tablet
          .getByRole("status")
          .filter({ hasText: "Item added to the grocery list." }),
      ).toBeVisible();
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      await withDb(async (db) => {
        const result = await db.query(
          'SELECT content, added_by FROM "ListItem" WHERE list_id = $1',
          [listId],
        );
        expect(result.rows).toEqual([{ content, added_by: A.parent }]);
      });
      // An explicitly submitted offline create survives a page restart and
      // repeated network flaps. The server sees the same operation key throughout.
      const offlineContent = `Offline grocery ${testInfo.project.name}`;
      const queueKeys: string[] = [];
      tablet.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url().endsWith(`/api/device/lists/${listId}/items`) &&
          request.postDataJSON()?.content === offlineContent
        )
          queueKeys.push(request.headers()["idempotency-key"]);
      });
      await tablet
        .getByRole("button", { name: "Add to list", exact: true })
        .click();
      await dialog.getByLabel("Grocery list").selectOption(listId);
      await dialog.getByLabel("Item", { exact: true }).fill(offlineContent);
      await tablet.context().setOffline(true);
      await dialog
        .getByRole("button", { name: "Add item", exact: true })
        .click();
      await expect(tablet.getByTestId("queued-grocery-add")).toContainText(
        "Waiting to add when connected.",
      );
      expect(queueKeys).toHaveLength(0);
      await tablet.getByTestId("queued-grocery-add").scrollIntoViewIfNeeded();
      await axeScan(tablet, testInfo, "device queued grocery add");
      await tablet.screenshot({
        path: testInfo.outputPath("queued-add-offline.png"),
        fullPage: true,
        animations: "disabled",
      });
      await tablet.route(`**/api/device/lists/${listId}/items`, (route) =>
        route.abort("internetdisconnected"),
      );
      await tablet.context().setOffline(false);
      await expect.poll(() => queueKeys.length).toBe(1);
      await tablet.reload();
      await expect(tablet.getByTestId("queued-grocery-add")).toContainText(
        offlineContent,
      );
      await expect.poll(() => queueKeys.length).toBe(2);
      for (let flap = 0; flap < 2; flap++) {
        await tablet.context().setOffline(true);
        await tablet.context().setOffline(false);
        await expect.poll(() => queueKeys.length).toBe(3 + flap);
      }
      await tablet.unroute(`**/api/device/lists/${listId}/items`);
      await tablet.context().setOffline(true);
      await tablet.context().setOffline(false);
      await expect(tablet.getByTestId("queued-grocery-add")).toHaveCount(0);
      expect(queueKeys.length).toBeGreaterThanOrEqual(5);
      expect(new Set(queueKeys).size).toBe(1);
      await withDb(async (db) => {
        const rows = await db.query(
          'SELECT content, added_by FROM "ListItem" WHERE list_id = $1 ORDER BY content',
          [listId],
        );
        expect(rows.rows).toEqual(
          [
            { content: offlineContent, added_by: A.parent },
            { content, added_by: A.parent },
          ].sort((a, b) => a.content.localeCompare(b.content)),
        );
      });
      // Another member can remove the chosen list while the form is open.
      // This is an ordinary missing resource, never a removed tablet.
      await tablet
        .getByRole("button", { name: "Add to list", exact: true })
        .click();
      // The page restart deliberately forgets the attribution-only selection.
      await tablet
        .getByTestId("who-is-this")
        .getByRole("button", { name: PARENT_FIRST, exact: true })
        .click();
      await dialog.getByLabel("Grocery list").selectOption(listId);
      await dialog
        .getByLabel("Item", { exact: true })
        .fill("Item after deletion");
      await withDb((db) =>
        db.query('DELETE FROM "List" WHERE id = $1', [listId]),
      );
      await dialog
        .getByRole("button", { name: "Add item", exact: true })
        .click();
      await expect(dialog).not.toBeVisible();
      await expect(tablet).toHaveURL(/\/device\/today$/);
      await expect(tablet.getByTestId("queued-grocery-add")).toContainText(
        "Waiting grocery add",
      );
      // The deleted target is intentionally not disclosed on the shared
      // tablet. Review is the only place where the saved operation can be
      // checked, so the original item must not be rendered here.
      await expect(tablet.getByTestId("queued-grocery-add")).toContainText(
        "This saved add's list cannot be confirmed here. Use Review saved changes to check it.",
      );
      await expect(tablet.getByTestId("queued-grocery-add")).not.toContainText(
        "Item after deletion",
      );
      // The target was deleted before submission, so the canonical server
      // outcome is that no item was resurrected. Keep the shared-device copy
      // privacy-preserving instead of asserting a transient queue message.
      await withDb(async (db) => {
        const result = await db.query(
          'SELECT COUNT(*)::int AS count FROM "ListItem" WHERE list_id = $1',
          [listId],
        );
        expect(result.rows[0].count).toBe(0);
      });
      await tablet.getByTestId("queued-grocery-add").scrollIntoViewIfNeeded();
      await axeScan(tablet, testInfo, "device conflicted grocery add");
      await tablet.screenshot({
        path: testInfo.outputPath("queued-add-conflict.png"),
        fullPage: true,
        animations: "disabled",
      });
      await tablet
        .getByRole("button", { name: "Remove queued add", exact: true })
        .click();
      await expect(tablet.getByTestId("queued-grocery-add")).toHaveCount(0);
      expect((await browserFetch(tablet, "/api/device/me")).status).toBe(200);
      await testInfo.attach("device-grocery-stale-list", {
        body: await tablet.screenshot(),
        contentType: "image/png",
      });
    } finally {
      releaseReply();
      await withDb(async (db) => {
        await db.query('DELETE FROM "List" WHERE id = $1', [listId]);
        await db.query(
          'UPDATE "Family" SET device_writes_enabled = false WHERE id = $1',
          [A.family],
        );
      });
      await parent.context.close();
    }
  });

  test("a parent pairs a tablet from settings and the tablet shows the board", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await pairViaUi(parent.page, tablet, "Kitchen tablet");
      await expectBoard(tablet);

      // Device audience: no links into person pages.
      const hrefs = await tablet
        .getByTestId("today-board")
        .locator("a")
        .evaluateAll((links) => links.map((a) => a.getAttribute("href")));
      expect(hrefs.filter((h) => h?.startsWith("/dashboard"))).toEqual([]);
      await expect(
        tablet.getByRole("button", { name: "Parent", exact: true }),
      ).toBeVisible();
      // Header (2026-11-19): only "+ Add to list" (writes on) and "Parent";
      // the household helper lives in parent mode.
      await expect(
        tablet.getByRole("button", { name: "Household helper", exact: true }),
      ).toHaveCount(0);
      await elevateWithPassword(tablet);

      // The helper reads only this already-authorized board, with no provider or writes.
      const helperRequests: string[] = [];
      const watchHelper = (request: import("@playwright/test").Request) => {
        if (request.method() !== "GET") helperRequests.push(request.url());
      };
      tablet.on("request", watchHelper);
      const helper = tablet.getByRole("button", {
        name: "Household helper",
        exact: true,
      });
      await helper.click();
      const helperDialog = tablet.getByRole("dialog", {
        name: "Household helper",
      });
      await expect(helperDialog).toBeVisible();
      await expect(helperDialog).toContainText(
        "does not make changes or use AI",
      );
      for (const question of [
        "What’s next today?",
        "What’s for dinner?",
        "Which chores are left?",
        "What do we need to buy?",
      ]) {
        await helperDialog
          .getByRole("button", { name: question, exact: true })
          .click();
        await expect(
          helperDialog.getByRole("heading", { name: question }),
        ).toBeVisible();
        expectClean(await helperDialog.innerHTML(), "household helper");
      }
      await helperDialog.getByRole("textbox").fill("What do we need to buy?");
      await helperDialog.getByRole("button", { name: "Show answer" }).click();
      await expect(helperDialog).toContainText("Milk × 2");
      await helperDialog.getByRole("textbox").fill("delete groceries");
      await helperDialog.getByRole("button", { name: "Show answer" }).click();
      await expect(helperDialog).toContainText(
        "Try one of the questions below",
      );
      await expect(helperDialog).not.toContainText("Milk × 2");
      await helperDialog.getByRole("textbox").fill("What do we need to buy?");
      await helperDialog.getByRole("button", { name: "Show answer" }).click();
      await expect(helperDialog.getByRole("link")).toHaveCount(0);
      await tablet.screenshot({
        path: `/tmp/device-helper-${testInfo.project.name}.png`,
      });
      await tablet.keyboard.press("Escape");
      await expect(helperDialog).toHaveCount(0);
      await expect(helper).toBeFocused();
      tablet.off("request", watchHelper);
      expect(helperRequests).toEqual([]);

      // The tablet holds device cookies only, never a person session.
      const names = (await tablet.context().cookies()).map((c) => c.name);
      expect(names).toEqual(
        expect.arrayContaining(["fp_device", "fp_device_refresh"]),
      );
      expect(names).not.toContain("session_token");

      // HTML, RSC payload and the device API carry no person profile or canary.
      expectClean(await tablet.content(), "/device/today HTML");
      const rsc = await tablet.evaluate(async () => {
        const res = await fetch("/device/today", { headers: { RSC: "1" } });
        return res.text();
      });
      expect(rsc.length).toBeGreaterThan(0);
      expectClean(rsc, "/device/today RSC payload");
      const api = await browserFetch(tablet, "/api/device/today");
      expect(api.status).toBe(200);
      expectClean(api.body, "GET /api/device/today");
      const me = await browserFetch(tablet, "/api/device/me");
      expect(me.status).toBe(200);
      expectClean(me.body, "GET /api/device/me");

      // A device alone never reaches a person page (§4 cold-launch redirect).
      await tablet.goto("/dashboard/budget");
      await expect(tablet).toHaveURL(/\/device\/today$/);
      await tablet.goto("/login");
      await expect(tablet).toHaveURL(/\/device\/today$/);

      // The parent's list shows it as active, with its recent activity.
      await parent.page.goto("/dashboard/settings/devices");
      const row = parent.page.getByTestId("device-row");
      await expect(row).toHaveCount(1);
      await expect(row).toContainText("Kitchen tablet");
      await expect(row).toContainText("Active");
      await expect(row).toContainText("Active now");
      await row.getByRole("button", { name: "Recent activity" }).click();
      await expect(row.getByTestId("device-activity")).toContainText(
        `Paired by ${PARENT_NAME}`,
      );
    } finally {
      await parent.context.close();
    }
  });

  test("parent mode with a tablet PIN: banner, Done, hide, reload, rename and remove", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      // PIN set in Settings → Family → Family tablet → Tablet PIN; common PINs are refused.
      await setPinViaSettings(parent.page, "123456");
      await expect(parent.page.getByTestId("pin-dialog")).toContainText(
        "too easy to guess",
      );
      await parent.page
        .getByTestId("pin-dialog")
        .getByRole("button", { name: "Cancel" })
        .click();
      await setPinViaSettings(parent.page, PIN);
      await expect(parent.page.getByTestId("tablet-pin")).toContainText(
        "Tablet PIN saved.",
      );

      await pairViaApi(parent.page, tablet);

      // A wrong PIN is refused without elevating.
      await tablet.getByRole("button", { name: "Parent", exact: true }).click();
      const sheet = tablet.getByTestId("elevation-sheet");
      await sheet
        .getByRole("button", { name: PARENT_FIRST, exact: true })
        .click();
      const pad = sheet.getByRole("group", {
        name: `Tablet PIN pad for ${PARENT_FIRST}`,
      });
      for (const digit of "135790") {
        await pad.getByRole("button", { name: digit, exact: true }).click();
      }
      await expect(sheet.getByRole("alert")).toContainText(
        "That PIN didn't work",
      );
      await sheet.getByRole("button", { name: "Close" }).click();

      // 1. Elevate, then "Done".
      await elevate(tablet);
      const banner = tablet.getByTestId("elevated-banner");
      await expect(banner).toContainText(`Parent mode: ${PARENT_FIRST}`);
      const dump = await storageDump(tablet);
      expect(dump).not.toContain("fpd1_");
      await banner.getByRole("button", { name: "Done" }).click();
      await expect(banner).toBeHidden();
      await expect(tablet.getByTestId("device-status")).toContainText(
        "Parent mode ended.",
      );
      // Back in shared mode, an elevated-only action is refused.
      const refused = await send(tablet, "PATCH", "/api/device/label", {
        label: "Sneaky",
      });
      expect(refused.status).toBe(403);
      expect(JSON.parse(refused.body).error.code).toBe("ELEVATION_REQUIRED");

      // 2. Backgrounding the app ends parent mode.
      await elevate(tablet);
      await tablet.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect(tablet.getByTestId("elevated-banner")).toBeHidden();
      await tablet.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          get: () => "visible",
        });
      });

      // 3. A reload ends parent mode (memory-only token).
      await elevate(tablet);
      await tablet.reload();
      await expect(region(tablet, "today")).toBeVisible();
      await expect(tablet.getByTestId("elevated-banner")).toBeHidden();
      expect(await storageDump(tablet)).not.toContain("fpd1_");

      // 4. Rename under parent mode.
      await elevate(tablet);
      await tablet
        .getByTestId("elevated-banner")
        .getByRole("button", { name: "Rename tablet" })
        .click();
      const rename = tablet.getByTestId("device-rename");
      await rename.getByLabel("Tablet name").fill("Hall tablet");
      await rename.getByRole("button", { name: "Save name" }).click();
      await expect(tablet.getByTestId("device-status")).toContainText(
        "Renamed to Hall tablet.",
      );

      // 5. "Remove this tablet" under parent mode purges and shows the removed screen.
      await tablet.evaluate(() =>
        localStorage.setItem("fp-device:v1:probe", "x"),
      );
      await tablet
        .getByTestId("elevated-banner")
        .getByRole("button", { name: "Remove this tablet" })
        .click();
      await tablet
        .getByTestId("device-remove")
        .getByRole("button", { name: "Remove tablet" })
        .click();
      await expect(tablet).toHaveURL(/\/device\/removed$/);
      await expect(tablet.getByTestId("device-removed")).toBeVisible();
      expect(await storageDump(tablet)).not.toContain("fp-device:v1:");

      await parent.page.goto("/dashboard/settings/devices");
      const row = parent.page.getByTestId("device-row");
      await expect(row).toContainText("Hall tablet");
      await expect(row).toHaveAttribute("data-status", "removed");
    } finally {
      await parent.context.close();
    }
  });

  test("removing the tablet in settings purges it on its next refresh", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await pairViaApi(parent.page, tablet);
      await elevateWithPassword(tablet);
      await tablet
        .getByRole("button", { name: "Household helper", exact: true })
        .click();
      await tablet
        .getByRole("button", { name: "What’s next today?", exact: true })
        .click();
      await expect(
        tablet.getByRole("dialog", { name: "Household helper" }),
      ).toBeVisible();
      await tablet.evaluate(() => {
        localStorage.setItem("fp-device:v1:probe:today", '{"cached":true}');
        localStorage.setItem("fp-device:v1:queue", "[]");
        sessionStorage.setItem("fp-device:v1:scratch", "x");
        localStorage.setItem("unrelated-key", "kept");
      });

      await parent.page.goto("/dashboard/settings/devices");
      const row = parent.page.getByTestId("device-row");
      await row.getByRole("button", { name: "Remove tablet" }).click();
      const dialog = parent.page.getByTestId("remove-device");
      await expect(dialog).toContainText(
        "It stops showing your family's information the next time it connects.",
      );
      await dialog.getByLabel("Lost or stolen").check();
      await dialog.getByRole("button", { name: "Remove tablet" }).click();
      await expect(row).toHaveAttribute("data-status", "removed");
      await expect(row).toContainText("Removed");
      await expect(row).toContainText("(lost)");

      // The board's own change check (every 25 s, #271) hits DEVICE_REVOKED and purges.
      await tablet.clock.runFor(5 * 60 * 1000);
      await expect(tablet).toHaveURL(/\/device\/removed$/);
      await expect(
        tablet.getByRole("heading", { name: "This tablet is disconnected" }),
      ).toBeVisible();
      await expect(
        tablet.getByRole("dialog", { name: "Household helper" }),
      ).toHaveCount(0);
      const dump = await storageDump(tablet);
      expect(dump).not.toContain("fp-device:v1:");
      expect(dump).toContain("unrelated-key");
      const names = (await tablet.context().cookies()).map((c) => c.name);
      expect(names).not.toContain("fp_device");
      expect(names).not.toContain("fp_device_refresh");

      // Back never returns to the household's data.
      await tablet.goBack();
      await expect(tablet.getByTestId("today-board")).toHaveCount(0);
      // The board route now sends the tablet to pairing.
      await tablet.goto("/device/today");
      await expect(tablet).toHaveURL(/\/device\/pair$/);

      await tablet.goto("/device/removed");
      await tablet.getByRole("link", { name: "Pair this tablet" }).click();
      await expect(tablet).toHaveURL(/\/device\/pair$/);
    } finally {
      await parent.context.close();
    }
  });

  test("replacing a tablet works at the 5-tablet limit and removes the old one", async ({
    page: oldTablet,
    browser,
  }, testInfo) => {
    const parent = await openContext(browser, testInfo, authFile("parentA"));
    const newTablet = await openContext(browser, testInfo);
    try {
      await pairViaApi(parent.page, oldTablet);
      // Fill the household to the limit with four more (spec-owned) tablets.
      await withDb(async (db) => {
        for (let i = 1; i <= 4; i++) {
          await db.query(
            `INSERT INTO "HouseholdDevice" (id, family_id, label, platform, paired_at, created_at, updated_at)
             VALUES ($1, $2, $3, 'web', $4, $4, $4)`,
            [
              `fx_e2e_device_spare_${i}`,
              A.family,
              `Spare tablet ${i}`,
              E2E_ANCHOR,
            ],
          );
        }
      });

      await parent.page.goto("/dashboard/settings/devices");
      await expect(parent.page.getByTestId("device-row")).toHaveCount(5);
      // A plain pairing is refused at the limit.
      await parent.page.getByRole("button", { name: "Pair a tablet" }).click();
      const dialog = parent.page.getByTestId("pair-dialog");
      await dialog.getByRole("button", { name: "Get a code" }).click();
      await expect(dialog.getByRole("alert")).toContainText("5 tablets");
      await dialog.getByRole("button", { name: "Cancel" }).click();

      const oldRow = parent.page
        .getByTestId("device-row")
        .filter({ hasText: "Kitchen tablet" });
      await oldRow.getByRole("button", { name: "Replace" }).click();
      await expect(
        dialog.getByLabel(
          "Remove Kitchen tablet when the new one is connected",
        ),
      ).toBeChecked();
      await dialog.getByLabel("Tablet name").fill("New kitchen tablet");
      await dialog.getByRole("button", { name: "Get a code" }).click();
      const code = (
        await dialog.getByTestId("pairing-code").innerText()
      ).trim();

      await newTablet.page.goto("/device/pair");
      await newTablet.page.getByLabel("Pairing code").fill(code);
      await newTablet.page.getByRole("button", { name: "Connect" }).click();
      const digits = (
        await newTablet.page.getByTestId("confirm-digits").innerText()
      ).trim();
      await expect(
        newTablet.page
          .getByRole("status")
          .filter({ hasText: "Waiting for a parent" }),
      ).toBeVisible();
      await runPairingPoll(parent.page);
      const digitsInput = dialog.getByLabel("Number on the tablet");
      await expect(digitsInput).toBeVisible({ timeout: 15_000 });
      await digitsInput.fill(digits);
      // Yes (recommended) is preselected: confirming turns tapping on.
      await expect(
        dialog.getByRole("radio", { name: /Yes \(recommended\)/ }),
      ).toBeChecked();
      const confirmed = confirmAnswered(parent.page);
      await dialog.getByRole("button", { name: "Connect tablet" }).click();
      expect((await confirmed).status()).toBe(200);
      await runPairingPoll(newTablet.page);
      await expect(newTablet.page).toHaveURL(/\/device\/today$/, {
        timeout: 20_000,
      });
      await runPairingPoll(parent.page);
      await expect(dialog.getByTestId("pair-writes-outcome")).toContainText(
        "Tapping is on.",
      );
      await expect
        .poll(() =>
          withDb(async (db) =>
            bool(
              (
                await db.query(
                  'SELECT device_writes_enabled FROM "Family" WHERE id = $1',
                  [A.family],
                )
              ).rows[0].device_writes_enabled,
            ),
          ),
        )
        .toBe(true);
      // Reported from the server's answer, not assumed.
      await expect(
        dialog
          .getByRole("status")
          .filter({ hasText: "Kitchen tablet was removed." }),
      ).toBeVisible({ timeout: 15_000 });
      await dialog.getByRole("button", { name: "Done" }).click();

      await expect(
        parent.page
          .getByTestId("device-row")
          .filter({ hasText: "New kitchen tablet" }),
      ).toHaveAttribute("data-status", "active");
      await expect(
        parent.page
          .getByTestId("device-row")
          .filter({ hasText: /^Kitchen tablet/ }),
      ).toHaveAttribute("data-status", "removed");
      await expect(
        parent.page.locator(
          '[data-testid="device-row"][data-status="removed"]',
        ),
      ).toContainText("(replaced)");

      // The old tablet is purged on its next refresh.
      await oldTablet.clock.runFor(5 * 60 * 1000);
      await expect(oldTablet).toHaveURL(/\/device\/removed$/);
    } finally {
      await newTablet.context.close();
      await parent.context.close();
    }
  });

  test("pairing handles an invalid code and a parent who cancels", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    await tablet.goto("/device/pair");
    await tablet.getByLabel("Pairing code").fill("ZZZZ-ZZZZ");
    await tablet.getByRole("button", { name: "Connect" }).click();
    await expect(
      tablet.getByTestId("device-pair").getByRole("alert"),
    ).toContainText("That code did not work");

    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await parent.page.goto("/dashboard/settings/devices");
      await parent.page.getByRole("button", { name: "Pair a tablet" }).click();
      const dialog = parent.page.getByTestId("pair-dialog");
      await dialog.getByRole("button", { name: "Get a code" }).click();
      const code = (
        await dialog.getByTestId("pairing-code").innerText()
      ).trim();

      await tablet.getByLabel("Pairing code").fill(code);
      await tablet.getByRole("button", { name: "Connect" }).click();
      await expect(tablet.getByTestId("confirm-digits")).toBeVisible();

      // The claim is stored: the parent's next poll shows the confirm step.
      await runPairingPoll(parent.page);
      await dialog
        .getByRole("button", { name: "This isn't my tablet" })
        .click({ timeout: 15_000 });
      await expect(dialog.getByRole("alert")).toContainText(
        "Pairing cancelled.",
      );
      // The cancel is stored: the tablet's next poll shows it.
      await runPairingPoll(tablet);
      await expect(
        tablet.getByRole("heading", { name: "Pairing was cancelled" }),
      ).toBeVisible({ timeout: 15_000 });
      await tablet.getByRole("button", { name: "Enter a new code" }).click();
      await expect(tablet.getByLabel("Pairing code")).toHaveValue("");
    } finally {
      await parent.context.close();
    }
  });

  test("teens and children never see device management", async ({
    browser,
  }, testInfo) => {
    const child = await openContext(browser, testInfo, authFile("childA"));
    try {
      await child.page.goto("/dashboard/settings/devices");
      await expect(child.page).toHaveURL(/\/dashboard$/);
      const api = await browserFetch(child.page, "/api/family/devices");
      expect(api.status).toBe(403);
    } finally {
      await child.context.close();
    }

    const teen = await openContext(browser, testInfo);
    try {
      const login = await teen.page.request.post("/api/auth/login", {
        data: {
          email: FIXTURE_EMAILS.familyA.teen,
          password: FIXTURE_PASSWORD,
        },
      });
      expect(login.status(), await login.text()).toBe(200);
      await teen.page.goto("/dashboard/settings/devices");
      await expect(teen.page).toHaveURL(/\/dashboard$/);
      // O-37: a teen opens their own Settings, which has no tablet entries.
      await teen.page.goto("/dashboard/settings");
      await expect(teen.page).toHaveURL(/\/dashboard\/settings$/);
      await teen.page
        .getByRole("button", { name: "Privacy & data", exact: true })
        .click();
      await expect(
        teen.page.getByRole("heading", { name: "Privacy & data" }),
      ).toBeVisible();
      await expect(teen.page.getByText("Tablet PIN")).toHaveCount(0);
      await expect(
        teen.page.locator('a[href="/dashboard/settings/devices"]'),
      ).toHaveCount(0);
      const api = await browserFetch(teen.page, "/api/family/devices");
      expect(api.status).toBe(403);
      const pin = await send(teen.page, "PUT", "/api/users/elevation-pin", {
        pin: PIN,
        currentPassword: FIXTURE_PASSWORD,
      });
      expect(pin.status).toBe(403);
    } finally {
      await teen.context.close();
    }
  });

  test("axe: pair, removed, elevated banner and device list", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    await tablet.goto("/device/pair");
    await expect(tablet.getByLabel("Pairing code")).toBeVisible();
    await axeScan(tablet, testInfo, "/device/pair");

    await tablet.goto("/device/removed");
    await expect(tablet.getByTestId("device-removed")).toBeVisible();
    await axeScan(tablet, testInfo, "/device/removed");

    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await setPinViaSettings(parent.page, PIN);
      await expect(parent.page.getByTestId("tablet-pin")).toContainText(
        "Tablet PIN saved.",
      );
      await axeScan(
        parent.page,
        testInfo,
        "/dashboard/settings (tablet PIN row)",
        '[data-testid="tablet-pin"]',
      );
      await parent.page
        .getByTestId("tablet-pin")
        .getByRole("button", { name: "Change PIN" })
        .click();
      await expect(parent.page.getByTestId("pin-dialog")).toBeVisible();
      await axeScan(
        parent.page,
        testInfo,
        "tablet PIN dialog",
        '[data-testid="pin-dialog"]',
      );
      await parent.page
        .getByTestId("pin-dialog")
        .getByRole("button", { name: "Cancel" })
        .click();

      await pairViaApi(parent.page, tablet);
      await elevate(tablet);
      await axeScan(tablet, testInfo, "/device/today (parent mode)");

      await parent.page.goto("/dashboard/settings/devices");
      await expect(parent.page.getByTestId("device-row")).toHaveCount(1);
      await axeScan(parent.page, testInfo, "/dashboard/settings/devices");

      await parent.page.getByRole("button", { name: "Pair a tablet" }).click();
      await parent.page
        .getByTestId("pair-dialog")
        .getByRole("button", { name: "Get a code" })
        .click();
      await expect(
        parent.page.getByTestId("pair-dialog").getByTestId("pairing-code"),
      ).toBeVisible();
      await axeScan(parent.page, testInfo, "pair dialog (code)");
    } finally {
      await parent.context.close();
    }
  });

  test("@visual shared tablet baselines", async ({
    page: tablet,
    browser,
  }, testInfo) => {
    test.skip(
      !TABLET_PROJECTS.includes(testInfo.project.name),
      "Tablet baselines are kept for the two primary tablet sizes only.",
    );

    await tablet.goto("/device/pair");
    await expect(tablet.getByLabel("Pairing code")).toBeVisible();
    await tablet.evaluate(() => document.fonts.ready);
    await tablet.mouse.move(0, 0);
    await expect(tablet).toHaveScreenshot("device-pair.png", {
      fullPage: true,
    });

    await tablet.goto("/device/removed");
    await expect(tablet.getByTestId("device-removed")).toBeVisible();
    await tablet.evaluate(() => document.fonts.ready);
    await expect(tablet).toHaveScreenshot("device-removed.png", {
      fullPage: true,
    });

    const parent = await openContext(browser, testInfo, authFile("parentA"));
    try {
      await setPinViaSettings(parent.page, PIN);
      await expect(parent.page.getByTestId("tablet-pin")).toContainText(
        "Tablet PIN saved.",
      );
      await pairViaApi(parent.page, tablet);
      await elevate(tablet);
      await tablet.evaluate(() => document.fonts.ready);
      await tablet.mouse.move(0, 0);
      await expect(tablet.getByTestId("elevated-banner")).toHaveScreenshot(
        "device-elevated-banner.png",
      );

      await parent.page.goto("/dashboard/settings/devices");
      const list = parent.page.getByTestId("device-list");
      await expect(list.getByTestId("device-row")).toContainText("Active now");
      await parent.page.evaluate(() => document.fonts.ready);
      await parent.page.mouse.move(0, 0);
      await expect(list).toHaveScreenshot("device-list.png");
    } finally {
      await parent.context.close();
    }
  });
});

for (const locale of ["en", "es"] as const) {
  test(`${locale} grocery localization on the shared device`, async ({
    page: tablet,
    browser,
  }, info) => {
    test.skip(
      ![
        "phone-390x844",
        "tablet-portrait-800x1280",
        "fridge-landscape-1280x800",
      ].includes(info.project.name),
      "representative phone, portrait and fridge layouts",
    );
    const text = groceryText(locale);
    const parent = await openContext(browser, info, authFile("parentA"));
    const listId = "fx_e2e_localized_grocery";
    await tablet.addInitScript(
      (value) => localStorage.setItem("familyPlanner_language", value),
      locale,
    );
    try {
      await withDb(async (db) => {
        await db.query('DELETE FROM "List" WHERE id = $1', [listId]);
        await db.query(
          'INSERT INTO "List" (id, family_id, name, type, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, NOW(), NOW())',
          [listId, A.family, "Localized grocery fixture", "grocery", A.parent],
        );
        await db.query(
          'UPDATE "Family" SET device_writes_enabled = true WHERE id = $1',
          [A.family],
        );
      });
      await pairViaApi(parent.page, tablet);
      // The header trigger is "+ Add to list" (2026-11-19); the dialog keeps its title.
      await tablet
        .getByRole("button", {
          name: locale === "es" ? "Añadir a la lista" : "Add to list",
          exact: true,
        })
        .click();
      await tablet
        .getByTestId("who-is-this")
        .getByRole("button", { name: PARENT_FIRST, exact: true })
        .click();
      const dialog = tablet.getByTestId("device-grocery-add");
      await dialog
        .getByLabel(text("groceryList"), { exact: true })
        .selectOption(listId);
      await dialog
        .getByLabel(text("item"), { exact: true })
        .fill("Pan {quantity} 🥖");
      await tablet.context().setOffline(true);
      await expect(dialog).toContainText(text("deviceOfflineHint"));
      await checkGroceryControls(tablet, dialog, info, `device-form-${locale}`);
      await expect(
        dialog.getByLabel(text("item"), { exact: true }),
      ).toHaveValue("Pan {quantity} 🥖");
      await dialog
        .getByRole("button", { name: text("addItem"), exact: true })
        .click();
      const queued = tablet.getByRole("region", {
        name: text("deviceQueuedSection"),
        exact: true,
      });
      await expect(queued).toContainText("Pan {quantity} 🥖");
      await expect(queued).toContainText(text("deviceWaiting"));
      await checkGroceryControls(
        tablet,
        queued,
        info,
        `device-queued-${locale}`,
      );
      await withDb(async (db) => {
        const result = await db.query(
          'SELECT COUNT(*)::int AS count FROM "ListItem" WHERE list_id = $1',
          [listId],
        );
        expect(result.rows[0].count).toBe(0);
      });
    } finally {
      await tablet.context().setOffline(false);
      await parent.context.close();
      await withDb((db) =>
        db.query('DELETE FROM "List" WHERE id = $1', [listId]),
      );
    }
  });
}
