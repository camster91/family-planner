/**
 * Simple mode (Household settings). A Family A parent switches an existing
 * household (every legacy section on) to simple mode: the preview names what
 * will be hidden, navigation shows only Today, Calendar, Meals, Lists and
 * Explore, a deep link to a hidden section shows the calm "turned off" state,
 * and the card keeps the "Show more features" path. Flags are restored at the end.
 */
import type { BrowserContext } from "@playwright/test";
import { FIXTURE_IDS } from "../src/lib/fixtures/dataset";
import { assertFixtureTargetAllowed } from "../src/lib/fixtures/guard";
import { E2E_ANCHOR, authFile } from "./support/env";
import { browserFetch, browserSend, expect, test } from "./support/test";

const PROJECT = "desktop-1366x768";

async function guardContext(context: BrowserContext, baseURL: string) {
  assertFixtureTargetAllowed(process.env);
  expect(["localhost", "127.0.0.1", "[::1]"]).toContain(
    new URL(baseURL).hostname,
  );
  await context.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const local =
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      ["data:", "blob:"].includes(url.protocol);
    if (!local) return route.abort();
    if (["GET", "HEAD", "OPTIONS"].includes(request.method())) {
      return route.continue();
    }
    if (
      request.method() === "PATCH" &&
      url.pathname === "/api/family/features"
    ) {
      return route.continue();
    }
    return route.abort();
  });
}

type Flags = Record<string, boolean>;

async function readFlags(page: import("@playwright/test").Page) {
  const response = await browserFetch(page, "/api/family/features");
  expect(response.status, response.body).toBe(200);
  return (JSON.parse(response.body) as { features: Flags }).features;
}

test.use({ storageState: authFile("parentA") });

test("a parent switches to simple mode, and hidden sections stay calm", async ({
  page,
  baseURL,
}, info) => {
  test.skip(info.project.name !== PROJECT, "Runs once at desktop size");
  await guardContext(page.context(), baseURL!);
  await page.clock.install({ time: E2E_ANCHOR });

  const bootstrap = await page.goto("/dashboard/today");
  expect(bootstrap?.status()).toBe(200);
  const profile = await browserFetch(page, "/api/users");
  expect(profile.status, profile.body).toBe(200);
  expect(
    (JSON.parse(profile.body) as { user: { family_id?: string } }).user
      .family_id,
  ).toBe(FIXTURE_IDS.familyA.family);

  const original = await readFlags(page);
  // An existing household keeps what it had: nothing was switched off for it.
  expect(original.budget).toBe(true);
  expect(original.assistant).toBe(true);

  try {
    await page.goto("/dashboard/family/settings");
    const card = page.getByTestId("simple-mode-card");
    await expect(
      card.getByRole("heading", { name: "Simple mode" }),
    ).toBeVisible();
    await expect(card.getByTestId("simple-mode-state")).toHaveText("Off");
    await expect(
      card.getByText(/To turn a section on, open Features/),
    ).toBeVisible();

    await card.getByRole("button", { name: "Switch to simple mode" }).click();
    const preview = card.getByRole("region", {
      name: "Switch to simple mode?",
    });
    await expect(preview).toContainText("Budget");
    await expect(preview).toContainText("Assistant");
    await expect(preview).toContainText("Nothing is deleted");
    // Still nothing changed before the parent confirms.
    expect((await readFlags(page)).budget).toBe(true);

    await preview.getByRole("button", { name: "Use simple mode" }).click();
    await expect(card.getByText("Simple mode is on.")).toBeVisible();
    await expect(card.getByTestId("simple-mode-state")).toHaveText("On");

    const simple = await readFlags(page);
    for (const key of Object.keys(simple)) {
      if (
        [
          "chores",
          "calendar",
          "lists",
          "family",
          "emergency",
          "meals",
        ].includes(key)
      )
        expect(simple[key], key).toBe(true);
      else expect(simple[key], key).toBe(false);
    }

    // Navigation shows only the simple sections.
    const tabs = page.getByTestId("top-tabs").getByRole("link");
    await expect(tabs).toHaveText([
      "Today",
      "Calendar",
      "Meals",
      "Lists",
      "Explore",
    ]);
    await page.goto("/dashboard/family/more");
    const more = page.getByTestId("more-list");
    await expect(more.getByRole("link", { name: /Budget/ })).toHaveCount(0);
    await expect(more.getByRole("link", { name: /Family chat/ })).toHaveCount(
      0,
    );

    // A deep link to a hidden section is a calm off state, not a crash.
    await page.goto("/dashboard/budget");
    await expect(
      page.getByRole("heading", { name: "Budget is off", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Features" }),
    ).toBeVisible();
    expect((await browserFetch(page, "/api/budget/categories")).status).toBe(
      403,
    );

    // The card still offers the way back to more features.
    await page.goto("/dashboard/family/settings");
    const again = page.getByTestId("simple-mode-card");
    await expect(again.getByTestId("simple-mode-state")).toHaveText("On");
    await expect(
      again.getByRole("link", { name: /Show more features/ }),
    ).toHaveAttribute("href", "/dashboard/features");
  } finally {
    const restored = await browserSend(page, "PATCH", "/api/family/features", {
      features: original,
    });
    expect(restored.status, restored.body).toBe(200);
    expect(await readFlags(page)).toEqual(original);
  }
});
