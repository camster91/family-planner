/**
 * Browser journeys (#155): login, role gates, household isolation, logout.
 * Data: the #154 fixture households, seeded by e2e/global-setup.ts.
 */
import {
  buildFixtureDataset,
  FIXTURE_EMAILS,
  FIXTURE_IDS,
  FIXTURE_LONG_TEXT,
} from "../src/lib/fixtures/dataset";
import { authFile, E2E_ANCHOR, E2E_BASE_URL } from "./support/env";
import { goOffline, goOnline } from "./support/network";
import {
  browserFetch,
  browserSend,
  expect,
  loginViaUi,
  test,
} from "./support/test";

/** Titles that exist only in Family B. None may ever render for Family A. */
const FAMILY_B_ONLY = [
  "Blair Fixture-B",
  "Family B dentist",
  "Water the plants",
  "Family B movie night",
  "Family B to-dos",
  "Book car service",
  "Family B shopping",
  "Printer ink (Family B)",
  "Light bulbs (Family B)",
];
/** Titles that exist only in Family A. */
const FAMILY_A_ONLY = [
  "Avery Fixture-A",
  "Take out recycling",
  "Dentist (Casey)",
  "Weekend to-dos",
  "Mow the lawn",
  "Groceries",
  "Cheddar cheese",
  "Dish soap",
];

/**
 * Open items of a family's grocery/shopping lists in the order the fixture
 * uses for the Today board's shopping data (oldest first, then id), as
 * rendered titles. The board itself intentionally filters this to groceries.
 */
function openShoppingTitles(familyId: string) {
  const ds = buildFixtureDataset(E2E_ANCHOR);
  const lists = new Set(
    ds.lists
      .filter(
        (l) =>
          l.family_id === familyId &&
          (l.type === "grocery" || l.type === "shopping"),
      )
      .map((l) => l.id),
  );
  return ds.listItems
    .filter((i) => lists.has(i.list_id) && !i.checked)
    .sort(
      (a, b) =>
        (a.created_at as Date).getTime() - (b.created_at as Date).getTime() ||
        a.id.localeCompare(b.id),
    )
    .map((i) =>
      (i.quantity ?? 1) > 1 ? `${i.content} × ${i.quantity}` : i.content,
    );
}

/**
 * The routes middleware must bounce a child away from (src/lib/kid-access.ts).
 * A teen may open /dashboard/settings itself since O-37; the rest stay closed to teens too.
 * /dashboard/allowance left this list with D5 (#102): kids now get a read-only
 * view of their own allowance.
 */
const PARENT_ONLY_ROUTES = [
  "/dashboard/budget",
  "/dashboard/locations",
  "/dashboard/settings",
  "/dashboard/chores",
  "/dashboard/family",
];

test.describe("signed out", () => {
  test("protected route redirects to login with a return path", async ({
    page,
  }) => {
    await page.goto("/dashboard/chores");
    await expect(page).toHaveURL(/\/login\?redirect=%2Fdashboard%2Fchores$/);
    await expect(
      page.getByRole("heading", { name: "Welcome Back" }),
    ).toBeVisible();
  });

  test("wrong password shows an error and stays on login", async ({ page }) => {
    await loginViaUi(
      page,
      FIXTURE_EMAILS.familyA.parent,
      "not-the-fixture-password",
    );
    // Scoped to the form: Next.js also renders an (empty) role=alert route announcer.
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Invalid email or password",
    );
    await expect(page).toHaveURL(/\/login$/);
  });

  test("offline sign-in shows a recoverable error", async ({ page }) => {
    await page.goto("/login");
    await goOffline(page);
    await page.getByLabel("Email").fill(FIXTURE_EMAILS.familyA.parent);
    await page.getByLabel("Password", { exact: true }).fill("any-password");
    await page.getByRole("button", { name: "Sign In" }).click();
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "An unexpected error occurred",
    );
    await goOnline(page);
    await expect(page.getByRole("button", { name: "Sign In" })).toBeEnabled();
  });

  test("slow sign-in shows a busy state", async ({ page }) => {
    // Hold the login request until the busy state has been seen, then let it
    // through: deterministic, and no fixed delay.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/auth/login", async (route) => {
      await held;
      await route.continue();
    });
    await loginViaUi(page, FIXTURE_EMAILS.familyA.parent);
    await expect(
      page.getByRole("button", { name: "Signing in..." }),
    ).toBeDisabled();
    release();
    // One home (#269): a parent lands on the Today board.
    await expect(page).toHaveURL(/\/dashboard\/today$/);
  });

  test("parent logs in through the form and sees real Family A data", async ({
    page,
  }) => {
    await loginViaUi(page, FIXTURE_EMAILS.familyA.parent);
    // One home (#269): /dashboard sends a parent to the Today board.
    await expect(page).toHaveURL(/\/dashboard\/today$/);

    const main = page.locator("#main-content");
    // Server clock (E2E_SERVER_NOW) and browser clock both sit on the anchor.
    await expect(main.getByTestId("board-date")).toHaveText(
      "Monday, January 5",
    );
    // One true sentence for the parent: the household's chores due today,
    // plus Taylor's still-open overdue "Mow the lawn" (owner decision
    // 2026-11-19, src/lib/chore-today.ts), by person (#268). The parent has
    // none of their own, so no "My chores" list and no contradicting "All
    // done" empty state.
    await expect(main.getByTestId("home-summary-sentence")).toHaveText(
      "4 chores left today · Taylor 3, Casey 1",
    );
    await expect(main.getByText("All done for today!")).toHaveCount(0);
    await expect(main.getByTestId("my-chores")).toHaveCount(0);
    // Completed-but-unverified chore ("Unload dishwasher") waits for a check.
    await expect(
      main.getByRole("link", { name: "1 chore to check" }),
    ).toHaveAttribute("href", "/dashboard/chores");
    // Calm Today: that is the summary's only link, and one primary button.
    await expect(
      main.getByTestId("home-summary").getByRole("link"),
    ).toHaveCount(1);
    await expect(
      main
        .getByRole("navigation", { name: "Today quick actions" })
        .locator(":scope > button"),
    ).toHaveText(["Add or ask"]);
    // Seeded events still to come today, on the board.
    await expect(main.getByText("Dentist (Casey)").first()).toBeVisible();
    await expect(main.getByText("Soccer practice").first()).toBeVisible();
    // Parent-only budget moved behind Family → More: not on the home.
    await expect(main.getByText("Budget this month")).toHaveCount(0);
  });
});

test.describe("Family A parent", () => {
  test.use({ storageState: authFile("parentA") });

  test("chores page lists fixture chores and the verification queue", async ({
    page,
  }) => {
    await page.goto("/dashboard/chores");
    const main = page.locator("#main-content");
    await expect(
      main.getByRole("heading", { name: "Chores", level: 1 }),
    ).toBeVisible();
    // Due dates are UTC-midnight date-only values. In America/Toronto the
    // "Today" filter must not pull in tomorrow's chore (it used to, because the
    // date was parsed in local time and landed on the previous evening).
    await expect(main.getByText("Taylor · Today").first()).toBeVisible();
    await expect(main.getByText("Pack school bag")).toHaveCount(0);
    await main.getByRole("button", { name: "Week", exact: true }).click();
    await expect(main.getByText("Pack school bag")).toBeVisible();
    await expect(main.getByText("Casey · Tomorrow")).toBeVisible();
    await expect(main.getByText("Unload dishwasher")).toBeVisible();
  });

  test("calendar shows anchored planning ranges, fixture events and legacy month URLs", async ({
    page,
  }) => {
    await page.goto("/dashboard/calendar");
    const main = page.locator("#main-content");
    await expect(
      main.getByRole("heading", {
        name: "January 5, 2026 – Jan 11, 2026",
        level: 1,
        exact: true,
      }),
    ).toBeVisible();

    // The planner is a bounded range, not a monthly grid. Use Agenda on every
    // viewport so the 3 AM drop-off and the long title are both readable;
    // Week intentionally scrolls its clock to 8 AM after loading.
    await main.getByRole("button", { name: "Agenda", exact: true }).click();
    await expect(page).toHaveURL(
      /\/dashboard\/calendar\?year=2026&month=1&date=2026-01-05&view=agenda$/,
    );
    const range = main.getByRole("region", { name: "Calendar range" });
    for (const title of ["School drop-off", FIXTURE_LONG_TEXT.eventTitle]) {
      // The overlap disclosure also names the event. Assert its actionable
      // Agenda row, keeping the fixture-title visibility check unambiguous.
      await expect(
        range.getByRole("button").filter({ hasText: title }),
      ).toBeVisible();
    }

    // A legacy year/month URL anchors the first day of that month, not Today
    // or a full-month grid. No date= parameter may mask that compatibility path.
    await page.goto("/dashboard/calendar?year=2026&month=1&view=agenda");
    await expect(
      main.getByRole("heading", {
        name: "January 1, 2026 – Jan 7, 2026",
        level: 1,
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "Agenda", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const title of ["School drop-off", FIXTURE_LONG_TEXT.eventTitle]) {
      // The overlap disclosure also names the event. Assert its actionable
      // Agenda row, keeping the fixture-title visibility check unambiguous.
      await expect(
        range.getByRole("button").filter({ hasText: title }),
      ).toBeVisible();
    }

    // Review-first event import (#270) is off without a provider key (the E2E
    // server never has one): no Import button, and the route answers 404.
    await expect(
      main.getByRole("button", { name: "Import from text or photo" }),
    ).toHaveCount(0);
    const res = await browserSend(
      page,
      "POST",
      "/api/calendar/import-suggestions",
      { text: "Picture day next Friday" },
    );
    expect(res.status).toBe(404);
    expect(JSON.parse(res.body).error.code).toBe("EVENT_IMPORT_DISABLED");
  });

  test("parent-only budget page is reachable", async ({ page }) => {
    await page.goto("/dashboard/budget");
    await expect(page).toHaveURL(/\/dashboard\/budget$/);
    await expect(
      page.locator("#main-content").getByRole("heading", { name: "Budget" }),
    ).toBeVisible();
  });

  test("never renders Family B records on shared pages", async ({ page }) => {
    for (const path of [
      "/dashboard",
      "/dashboard/chores",
      "/dashboard/calendar",
      "/dashboard/lists",
    ]) {
      await page.goto(path);
      if (path === "/dashboard")
        await expect(page).toHaveURL(/\/dashboard\/today$/);
      await expect(page.locator("#main-content")).toBeVisible();
      const text = await page.locator("body").innerText();
      for (const title of FAMILY_B_ONLY) {
        expect(text, `${path} leaked "${title}"`).not.toContain(title);
      }
    }
  });

  test("own list shows its seeded items", async ({ page }) => {
    await page.goto(`/dashboard/lists/${FIXTURE_IDS.familyA.list}`);
    const main = page.locator("#main-content");
    await expect(main.getByText("Return library books")).toBeVisible();
    await expect(main.getByText("No items yet")).toHaveCount(0);
  });

  test("Family B list id in the URL does not expose its items", async ({
    page,
  }) => {
    await page.goto(`/dashboard/lists/${FIXTURE_IDS.familyB.list}`);
    await expect(page.locator("body")).not.toContainText("Book car service");
    await expect(page.locator("body")).not.toContainText("Family B to-dos");
  });

  test("collection APIs return no Family B rows", async ({ page }) => {
    await page.goto("/dashboard");
    // The parent home redirects through the server-rendered dashboard route.
    // Wait for that navigation before evaluating fetch in its browser context.
    await expect(page).toHaveURL(/\/dashboard\/today$/);
    await expect(
      page.getByRole("main", { name: "Herewoven dashboard", exact: true }),
    ).toBeVisible();
    for (const path of [
      "/api/chores",
      "/api/events",
      "/api/lists",
      "/api/rewards",
    ]) {
      const { status, body } = await browserFetch(page, path);
      expect(status, `${path} status`).toBe(200);
      expect(body, path).not.toContain(FIXTURE_IDS.familyB.family);
      for (const id of [
        FIXTURE_IDS.familyB.chore,
        FIXTURE_IDS.familyB.event,
        FIXTURE_IDS.familyB.list,
        FIXTURE_IDS.familyB.reward,
      ]) {
        expect(body, `${path} leaked ${id}`).not.toContain(id);
      }
    }
  });
});

test.describe("sign out", () => {
  // Logout bumps the user's token_version, revoking every session of that user.
  // Use an account whose session is not shared through e2e/.auth storage state.
  test("ends the session and revokes the old cookie", async ({
    page,
    context,
  }) => {
    await loginViaUi(page, FIXTURE_EMAILS.familyA.teen);
    await expect(page).toHaveURL(/\/dashboard$/);
    const oldSession = (await context.cookies()).find(
      (c) => c.name === "session_token",
    );
    expect(oldSession).toBeTruthy();

    await page.getByRole("button", { name: /User menu$/ }).click();
    await page.getByRole("button", { name: "Sign Out" }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\?redirect=%2Fdashboard$/);

    // Replaying the pre-logout cookie no longer authenticates.
    await context.addCookies([oldSession!]);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login\?redirect=%2Fdashboard$/);
  });
});

test.describe("Family B parent", () => {
  test.use({ storageState: authFile("parentB") });

  test("sees only its own sparse household", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/dashboard\/today$/);
    const main = page.locator("#main-content");
    // Water the plants is the teen's chore, due today: the parent's sentence
    // counts it for the teen.
    await expect(main.getByTestId("home-summary-sentence")).toHaveText(
      /^1 chore left today · \S+ 1$/,
    );
    let text = await page.locator("body").innerText();
    // "Groceries" is also the board's region heading; Family A's list of that
    // name is checked through its items below.
    for (const title of FAMILY_A_ONLY.filter((t) => t !== "Groceries")) {
      expect(text, `Family B dashboard leaked "${title}"`).not.toContain(title);
    }
    // The fixture keeps B's open shopping item meaningful, while the board's
    // Groceries region is grocery-only and therefore does not render it.
    const open = openShoppingTitles(FIXTURE_IDS.familyB.family);
    expect(open).toEqual(["Printer ink (Family B)"]);
    await expect(main.getByText("Printer ink (Family B)")).toHaveCount(0);
    await expect(main.getByText(/more to buy$/)).toHaveCount(0);
    await expect(main.getByText("Light bulbs (Family B)")).toHaveCount(0);
    for (const title of openShoppingTitles(FIXTURE_IDS.familyA.family)) {
      await expect(main.getByText(title)).toHaveCount(0);
    }

    await page.goto("/dashboard/chores");
    await expect(
      page.locator("#main-content").getByText("Water the plants"),
    ).toBeVisible();
    text = await page.locator("body").innerText();
    for (const title of FAMILY_A_ONLY) {
      expect(text, `Family B chores page leaked "${title}"`).not.toContain(
        title,
      );
    }
  });
});

test.describe("Family A child", () => {
  test.use({ storageState: authFile("childA") });

  test("lands on the kid home with only their own missions", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    // A second, hidden copy of the dashboard <main> can sit in the DOM while
    // its Suspense boundary streams in; only the rendered one is the page.
    const main = page.locator("#main-content").filter({ visible: true });
    await expect(main.getByText("Hi, Casey!")).toBeVisible();
    await expect(main.getByText("Tidy bedroom")).toBeVisible();
    await expect(main.getByText("Pack school bag")).toBeVisible();
    // The teen's chores and parent-only panels are not on a child's home.
    await expect(main.getByText("Take out recycling")).toHaveCount(0);
    await expect(main.getByText("Budget this month")).toHaveCount(0);
    await expect(
      main.getByText("Needs your review", { exact: false }),
    ).toHaveCount(0);
  });

  for (const route of PARENT_ONLY_ROUTES) {
    test(`is redirected away from ${route}`, async ({ page }) => {
      await page.goto(route);
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(
        page
          .locator("#main-content")
          .filter({ visible: true })
          .getByText("Hi, Casey!"),
      ).toBeVisible();
    });
  }

  test("nav hides links the child would be redirected away from", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    await expect(
      page
        .locator("#main-content")
        .filter({ visible: true })
        .getByText("Hi, Casey!"),
    ).toBeVisible();
    for (const path of ["/dashboard/calendar", "/dashboard/family"]) {
      await expect(page.locator(`nav a[href="${path}"]`)).toHaveCount(0);
    }
    // Lists joined the kid allowlist with D9 (#102).
    for (const path of ["/dashboard/emergency", "/dashboard/lists"]) {
      await expect(
        page.locator(`nav a[href="${path}"]`).first(),
      ).toBeAttached();
    }
  });

  test("D9: opens Lists and a list read/tick-only (no create or delete)", async ({
    page,
  }) => {
    await page.goto("/dashboard/lists");
    await expect(page).toHaveURL(/\/dashboard\/lists$/);
    const main = page.locator("#main-content");
    await expect(main.getByText("Groceries").first()).toBeVisible();
    // A child cannot create a list: no "New list" link.
    await expect(main.getByRole("link", { name: "New list" })).toHaveCount(0);

    await page.goto(`/dashboard/lists/${FIXTURE_IDS.familyA.list}`);
    await expect(main.getByText("Return library books")).toBeVisible();
    // Deleting a list is parent-only.
    await expect(
      page.getByRole("button", { name: /^Delete list / }),
    ).toHaveCount(0);

    // Direct API: adding an item is allowed for a child, creating a list is not.
    const create = await browserSend(page, "POST", "/api/lists/create", {
      name: "Child list",
      type: "todo",
    });
    expect(create.status).toBe(403);
    expect(create.body).toContain("Ask a parent");
  });

  test("D4: capture API refuses a child with 'Ask a parent to add this.'", async ({
    page,
  }) => {
    await page.goto("/dashboard");
    const status = await browserFetch(page, "/api/capture");
    expect(status.status).toBe(200);
    expect(JSON.parse(status.body)).toMatchObject({
      allowed: false,
      message: "Ask a parent to add this.",
    });
    const res = await browserSend(page, "POST", "/api/capture", {
      text: "dentist tuesday 3pm",
    });
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({
      error: "Ask a parent to add this.",
    });
    // The capture box lives on the calendar, which a child cannot open.
    await page.goto("/dashboard/calendar");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("kid-allowlisted emergency page stays reachable", async ({ page }) => {
    await page.goto("/dashboard/emergency");
    await expect(page).toHaveURL(/\/dashboard\/emergency$/);
  });

  test("parent-only APIs refuse a direct request", async ({ page }) => {
    await page.goto("/dashboard");
    for (const path of ["/api/budget/transactions", "/api/budget/stats"]) {
      const { status } = await browserFetch(page, path);
      expect(status, path).toBe(403);
    }
  });
});

// D2 + D5 (#102). Handoff and allowance are default-off features with no
// fixture rows, so the Family A parent switches them on and creates a handoff
// through the real API, and everything is put back afterwards. The projects
// run with one worker, so no other test observes the temporary state.
test.describe("Family A child — handoff and allowance (D2, D5)", () => {
  test.use({ storageState: authFile("childA") });

  test("child sees only the sitter and times; allowance is own-rows, read-only", async ({
    page,
    browser,
  }) => {
    const parentCtx = await browser.newContext({
      storageState: authFile("parentA"),
      baseURL: E2E_BASE_URL,
    });
    const parent = await parentCtx.newPage();
    await parent.goto("/dashboard");
    await expect(parent).toHaveURL(/\/dashboard\/today$/);
    const original = JSON.parse(
      (await browserFetch(parent, "/api/family/features")).body,
    ).features;
    let handoffId: string | null = null;
    try {
      const enable = await browserSend(
        parent,
        "PATCH",
        "/api/family/features",
        {
          features: { ...original, handoff: true, allowance: true },
        },
      );
      expect(enable.status, enable.body).toBe(200);
      const created = await browserSend(parent, "POST", "/api/handoff", {
        sitter_name: "E2E Sitter Sam",
        sitter_phone: "555-0199",
        code_words: "E2E-PINEAPPLE",
        house_notes: "E2E alarm code 2468",
        pickup_authorized: "E2E Grandma",
        arrival_time: "2026-01-05T22:00:00.000Z",
      });
      expect(created.status, created.body).toBe(201);
      handoffId = JSON.parse(created.body).handoff.id;

      // Handoff page: the sitter's name is there, nothing sensitive is.
      await page.goto("/dashboard/handoff");
      await expect(page).toHaveURL(/\/dashboard\/handoff$/);
      const main = page.locator("#main-content");
      await expect(main.getByText("E2E Sitter Sam")).toBeVisible();
      const text = await page.locator("body").innerText();
      for (const secret of [
        "E2E-PINEAPPLE",
        "555-0199",
        "2468",
        "E2E Grandma",
      ]) {
        expect(text, `child handoff view leaked ${secret}`).not.toContain(
          secret,
        );
      }
      await expect(
        page.getByRole("button", { name: "Edit handoff" }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Share with sitter" }),
      ).toHaveCount(0);

      const api = JSON.parse((await browserFetch(page, "/api/handoff")).body);
      const mine = api.handoffs.find((h: { id: string }) => h.id === handoffId);
      expect(Object.keys(mine).sort()).toEqual([
        "arrival_time",
        "departure_time",
        "id",
        "sitter_name",
      ]);

      // Allowance: reachable, read-only, only rows paid to this child.
      await page.goto("/dashboard/allowance");
      await expect(page).toHaveURL(/\/dashboard\/allowance$/);
      await expect(
        main.getByRole("heading", { name: "Allowance", exact: true }),
      ).toBeVisible();
      await expect(main.getByRole("button", { name: "Add" })).toHaveCount(0);
      const allowance = await browserFetch(page, "/api/allowance");
      expect(allowance.status).toBe(200);
      for (const row of JSON.parse(allowance.body).items) {
        expect(row.to_user_id).toBe(FIXTURE_IDS.familyA.child);
      }
      const pay = await browserSend(page, "POST", "/api/allowance", {
        to_user_id: FIXTURE_IDS.familyA.child,
        amount: 100,
      });
      expect(pay.status).toBe(403);
    } finally {
      if (handoffId) {
        await browserSend(parent, "DELETE", `/api/handoff/${handoffId}`);
      }
      await browserSend(parent, "PATCH", "/api/family/features", {
        features: original,
      });
      await parentCtx.close();
    }
  });
});
