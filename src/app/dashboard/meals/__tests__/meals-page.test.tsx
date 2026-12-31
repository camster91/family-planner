/**
 * @jest-environment jsdom
 */
jest.mock("@/lib/review-document-browser", () =>
  require("@/__tests__/helpers/legacy-recipe-review").legacyRecipeReviewMock(),
);
import * as React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@/i18n";
import { toDateOnlyLocal } from "@/lib/dates";
import MealsPage from "../page";
import { ToastProvider } from "@/components/ui/toast";

jest.mock("../meals-board.module.css", () => ({}));

jest.mock("@/components/providers/features-provider", () => ({
  useFeatureEnabled: () => true,
}));

jest.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/meals",
  useSearchParams: () => {
    const [search, setSearch] = React.useState(window.location.search);
    React.useEffect(() => {
      const update = () => setSearch(window.location.search);
      window.addEventListener("popstate", update);
      return () => window.removeEventListener("popstate", update);
    }, []);
    return new URLSearchParams(search);
  },
  useRouter: () => ({
    replace: (url: string) => {
      window.history.replaceState({}, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    },
    push: (url: string) => {
      window.history.pushState({}, "", url);
      window.dispatchEvent(new PopStateEvent("popstate"));
    },
  }),
}));

beforeEach(() => window.history.replaceState({}, "", "/dashboard/meals"));

const today = toDateOnlyLocal(new Date());
const todayIso = `${today}T00:00:00.000Z`;

const LASAGNA = {
  id: "r_lasagna",
  title: "Veggie lasagna",
  prep_time: 25,
  cook_time: 45,
  servings: 6,
};

type Call = { url: string; method: string; body: unknown };

/** When set, the week comes back in two pages (first meal, then the rest). */
let twoMealPages = false;
function mealPage(meals: unknown[], url?: string) {
  const query = url ? new URL(url, "https://example.test").searchParams : null;
  if (twoMealPages) {
    const cursor = query?.get("cursor");
    return cursor
      ? { meals: meals.slice(1), nextCursor: null }
      : { meals: meals.slice(0, 1), nextCursor: "fixture-page-2" };
  }
  return {
    meals: meals.filter((row) => {
      const date = (row as { date?: unknown })?.date;
      return (
        !query ||
        typeof date !== "string" ||
        (date >= `${query.get("start")}T00:00:00.000Z` &&
          date < `${query.get("end")}T00:00:00.000Z`)
      );
    }),
    nextCursor: null,
  };
}

function setup({
  meals,
  mealsStatus = 200,
  membersStatus = 200,
  saveError,
  deleteResponse = 200,
  deleteRead,
}: {
  meals: unknown[];
  mealsStatus?: number;
  membersStatus?: number;
  /** Answer meal POST/PATCH with this status and server error. */
  saveError?: { status: number; error: string };
  deleteResponse?: number | "network" | "abort";
  deleteRead?: "network" | Array<{ status: number; body?: unknown }>;
}) {
  const calls: Call[] = [];
  const deleteReadQueue = Array.isArray(deleteRead) ? [...deleteRead] : null;
  const fetchMock = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      const json = (status: number, data: unknown) =>
        ({
          ok: status >= 200 && status < 300,
          status,
          json: async () => data,
        }) as Response;
      if (url === "/api/meals/create" && method === "GET")
        return json(200, {
          userId: "fixture_parent",
          familyId: "fixture_family",
        });
      if (url.startsWith("/api/meals?"))
        return json(
          mealsStatus,
          mealsStatus === 200 ? mealPage(meals, url) : { error: "boom" },
        );
      if (url === "/api/family/members")
        return json(membersStatus, {
          members: [
            { id: "cook_a", name: "Alex", role: "parent" },
            { id: "cook_b", name: "Sam", role: "teen" },
          ],
        });
      if (url === `/api/recipes/${LASAGNA.id}`)
        return json(200, { recipe: LASAGNA });
      if (url.startsWith("/api/recipes"))
        return json(200, { recipes: [LASAGNA], nextOffset: null });
      if (url.startsWith("/api/meals/") && method === "GET") {
        if (deleteRead === "network") throw new TypeError("network");
        const next = deleteReadQueue?.shift();
        const mealId = new URL(url, "https://example.test").searchParams.get(
          "id",
        );
        return json(
          next?.status ?? 200,
          next?.body ?? {
            state: "present",
            meal: { id: mealId },
            context: {
              userId: "fixture_parent",
              familyId: "fixture_family",
              generation: 0,
            },
          },
        );
      }
      if (
        saveError &&
        (method === "POST" || method === "PATCH") &&
        url.startsWith("/api/meals")
      )
        return json(saveError.status, { error: saveError.error });
      if (url === "/api/meals/create" && method === "POST")
        return json(201, { mealId: "new" });
      if (url === "/api/meals" && method === "POST")
        return json(201, { meal: { id: "new" } });
      if (url.startsWith("/api/meals/") && method === "PATCH")
        return json(200, { meal: { id: "x" } });
      if (url.startsWith("/api/meals/") && method === "DELETE") {
        if (deleteResponse === "network") throw new TypeError("network");
        if (deleteResponse === "abort") {
          const error = new Error("aborted");
          error.name = "AbortError";
          throw error;
        }
        return json(deleteResponse, { success: deleteResponse < 300 });
      }
      return json(404, {});
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  window.confirm = jest.fn(() => false);
  window.alert = jest.fn();
  render(
    <I18nProvider>
      <ToastProvider>
        <MealsPage />
      </ToastProvider>
    </I18nProvider>,
  );
  return { calls, fetchMock };
}

const dinnerA = {
  id: "meal_a",
  meal_type: "dinner",
  recipe_name: "Tacos",
  notes: null,
  date: todayIso,
  recipe: null,
};
const dinnerB = {
  id: "meal_b",
  meal_type: "dinner",
  recipe_name: "Green salad",
  notes: null,
  date: todayIso,
  recipe: null,
};

async function todayCard() {
  const cards = await screen.findAllByTestId("meal-day");
  return cards.find((c) => c.getAttribute("data-day") === today)!;
}

// Retain committed handlers to exercise same-tick races before disabled DOM updates.
function handler<T>(element: HTMLElement, name: string): T {
  const key = Object.keys(element).find((key) =>
    key.startsWith("__reactProps$"),
  )!;
  return (element as unknown as Record<string, Record<string, T>>)[key][name];
}

describe("/dashboard/meals", () => {
  it("carries requested portions into the review editor without changing the recipe or saving", async () => {
    window.history.replaceState(
      {},
      "",
      `/dashboard/meals?recipe=${LASAGNA.id}&compose=meal&servings=8&start=2026-01-08`,
    );
    const { calls } = setup({ meals: [] });
    const dialog = await screen.findByTestId("meal-modal");
    expect(within(dialog).getByLabelText("Date")).toHaveValue("2026-01-08");
    expect(within(dialog).getByLabelText("Servings (optional)")).toHaveValue(8);
    expect(LASAGNA.servings).toBe(6);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    await waitFor(() =>
      expect(window.location.search).toBe("?start=2026-01-08"),
    );
  });
  it('loads more meals on request, then shows no "All meals loaded" button', async () => {
    twoMealPages = true;
    try {
      const user = userEvent.setup();
      setup({ meals: [dinnerA, dinnerB] });
      const more = await screen.findByRole("button", {
        name: "Load more meals",
      });
      await user.click(more);
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Load more meals" }),
        ).toBeNull(),
      );
      expect(
        screen.queryByRole("button", { name: "All meals loaded" }),
      ).toBeNull();
      expect(screen.queryByText("All meals loaded")).toBeNull();
    } finally {
      twoMealPages = false;
    }
  });

  it("shows all seven dinners first and discloses other slots per day without writes", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [
        dinnerA,
        dinnerB,
        {
          ...dinnerA,
          id: "snack_a",
          meal_type: "snack",
          recipe_name: "Apples",
        },
      ],
    });
    const cards = await screen.findAllByTestId("meal-day");
    expect(cards).toHaveLength(7);
    const card = await todayCard();
    expect(
      within(card)
        .getAllByTestId("meal-row")
        .map((row) => row.textContent),
    ).toEqual([
      expect.stringContaining("Tacos"),
      expect.stringContaining("Green salad"),
    ]);
    expect(
      within(card).queryByRole("button", {
        name: /^Add breakfast Nothing planned ?,/i,
      }),
    ).toBeNull();
    const disclosure = within(card).getByRole("button", {
      name: /Other meals/,
    });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    await user.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(
      document.getElementById(disclosure.getAttribute("aria-controls")!)
        ?.hidden,
    ).toBe(false);
    expect(
      within(card).getByRole("button", {
        name: /^Add breakfast Nothing planned ?,/i,
      }),
    ).toBeTruthy();
    expect(within(card).getAllByTestId("meal-row")).toHaveLength(3);
    expect(
      within(cards.find((c) => c !== card)!)
        .getByRole("button", { name: /Other meals/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
    await user.click(disclosure);
    expect(within(card).queryByRole("button", { name: /Apples/ })).toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });
  it("keeps each dated disclosure open through a deferred post-save reload", async () => {
    const user = userEvent.setup();
    const { fetchMock } = setup({ meals: [] });
    const cards = await screen.findAllByTestId("meal-day");
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    await user.click(
      within(card).getByRole("button", {
        name: /^Add breakfast Nothing planned ?,/i,
      }),
    );
    await user.type(screen.getByLabelText("Recipe name"), "Porridge");
    let release!: (response: Response) => void;
    const realMock = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).startsWith("/api/meals?")
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : realMock(input, init),
    );
    await user.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(release).toBeDefined());
    await act(async () =>
      release({
        ok: true,
        json: async () => ({
          nextCursor: null,
          meals: [
            {
              ...dinnerA,
              id: "breakfast_saved",
              meal_type: "breakfast",
              recipe_name: "Porridge",
            },
          ],
        }),
      } as Response),
    );
    const refreshed = await todayCard();
    expect(
      within(refreshed)
        .getByRole("button", { name: /Other meals/ })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      within(refreshed).getByRole("button", { name: /Porridge/ }),
    ).toBeTruthy();
    const otherDate = cards
      .find((node) => node !== card)!
      .getAttribute("data-day");
    const other = screen
      .getAllByTestId("meal-day")
      .find((node) => node.getAttribute("data-day") === otherDate)!;
    expect(
      within(other)
        .getByRole("button", { name: /Other meals/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("keeps a truthful visible calendar date beside Today", async () => {
    setup({ meals: [] });
    const heading = within(await todayCard()).getByRole("heading", {
      level: 3,
    });
    const expected = new Date(`${today}T12:00:00`).toLocaleDateString("en-US", {
      weekday: "long",
      month: "long",
      day: "numeric",
    });
    expect(heading.textContent).toContain(expected);
  });

  it("names each day disclosure and counts canonical non-dinner meals, not slots", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [
        dinnerA,
        dinnerB,
        {
          ...dinnerA,
          id: "snack_a",
          meal_type: "snack",
          recipe_name: "Apples",
        },
        {
          ...dinnerB,
          id: "snack_b",
          meal_type: "snack",
          recipe_name: "Yogurt",
        },
      ],
    });
    const card = await todayCard();
    const disclosure = within(card).getByRole("button", {
      name: /Other meals · 2,/,
    });
    expect(disclosure.getAttribute("aria-label")).toContain(
      new Date(`${today}T12:00:00`).toLocaleDateString("en-US", {
        weekday: "long",
        month: "long",
        day: "numeric",
      }),
    );
    disclosure.focus();
    await user.keyboard("{Enter}");
    expect(
      within(card)
        .getAllByTestId("meal-row")
        .map((row) => row.getAttribute("data-meal-id")),
    ).toEqual(["meal_a", "meal_b", "snack_a", "snack_b"]);
    await user.click(
      within(card).getByRole("button", { name: /^Add another snack,/ }),
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Date")).toHaveProperty(
      "value",
      today,
    );
    expect(within(dialog).getByLabelText("Meal")).toHaveProperty(
      "value",
      "snack",
    );
    await user.keyboard("{Escape}");
    await user.click(within(card).getByRole("button", { name: /Yogurt/ }));
    expect(
      within(screen.getByRole("dialog")).getByLabelText("Recipe name"),
    ).toHaveProperty("value", "Yogurt");
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0);
  });

  it.each(["POST", "PATCH", "DELETE", "Close", "Escape"] as const)(
    "blocks retained meal %s in the same batch after recipe creation starts",
    async (action) => {
      const user = userEvent.setup();
      const { calls, fetchMock } = setup({
        meals: action === "POST" ? [] : [dinnerA],
      });
      if (action === "POST") {
        await user.click(
          within(await todayCard()).getByRole("button", {
            name: /^Add dinner Nothing planned ?,/i,
          }),
        );
      } else {
        await user.click(await screen.findByTestId("meal-row"));
      }
      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: /^(Saved|Search saved recipes)$/ }),
      );
      await user.click(
        within(dialog).getByRole("button", { name: "New recipe" }),
      );
      const editor = await screen.findByTestId("recipe-quick-create");
      await user.type(
        within(editor).getByLabelText("Recipe name"),
        "Inline soup",
      );
      const saveRecipe = handler<() => void>(
        within(editor).getByRole("button", { name: "Save recipe" }),
        "onClick",
      );
      const submitMeal = handler<
        (event: { preventDefault: () => void }) => void
      >(dialog.querySelector("form")!, "onSubmit");
      const attempt =
        action === "POST" || action === "PATCH"
          ? () => submitMeal({ preventDefault: jest.fn() })
          : action === "Escape"
            ? () =>
                document.dispatchEvent(
                  new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                  }),
                )
            : handler<() => void>(
                within(dialog).getByRole("button", {
                  name: action === "DELETE" ? "Delete" : "Close",
                }),
                "onClick",
              );
      const original = fetchMock.getMockImplementation()!;
      let resolve!: (response: Response) => void;
      fetchMock.mockImplementation((input, init) => {
        if (String(input) === "/api/recipes" && init?.method === "POST") {
          calls.push({
            url: String(input),
            method: "POST",
            body: JSON.parse(String(init.body)),
          });
          return new Promise<Response>((done) => {
            resolve = done;
          });
        }
        return original(input, init);
      });
      await act(async () => {
        saveRecipe();
        attempt();
      });
      expect(
        calls.filter(
          (c) => c.url.startsWith("/api/meals") && c.method !== "GET",
        ),
      ).toHaveLength(0);
      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(
        calls.filter((c) => c.url === "/api/recipes" && c.method === "POST"),
      ).toHaveLength(1);
      await act(async () => {
        resolve({
          ok: true,
          status: 201,
          json: async () => ({
            recipe: { ...LASAGNA, id: "inline", title: "Inline soup" },
          }),
        } as Response);
      });
      expect(within(dialog).getByLabelText("Recipe (optional)")).toHaveProperty(
        "value",
        "inline",
      );
      expect(
        within(dialog).getByRole("button", { name: "Save" }),
      ).toHaveProperty("disabled", false);
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      expect(
        calls.filter(
          (c) => c.url.startsWith("/api/meals") && c.method !== "GET",
        ),
      ).toHaveLength(1);
      expect(
        calls.find((c) => c.url.startsWith("/api/meals") && c.method !== "GET")
          ?.body,
      ).toMatchObject({ recipe_id: "inline" });
    },
  );
  it.each([
    ["POST", false],
    ["PATCH", false],
    ["DELETE", false],
    ["POST", true],
    ["PATCH", true],
    ["DELETE", true],
  ] as const)(
    "blocks inline recipe creation during deferred meal %s (editor open: %s)",
    async (method, editorOpen) => {
      const user = userEvent.setup();
      const { calls, fetchMock } = setup({
        meals: method === "POST" ? [] : [dinnerA],
      });
      if (method === "POST") {
        await user.click(
          within(await todayCard()).getByRole("button", {
            name: /^Add dinner Nothing planned ?,/i,
          }),
        );
      } else {
        await user.click(await screen.findByTestId("meal-row"));
      }
      const dialog = screen.getByRole("dialog");
      await user.click(
        within(dialog).getByRole("button", { name: /^(Saved|Search saved recipes)$/ }),
      );
      const newRecipe = within(dialog).getByRole("button", {
        name: "New recipe",
      });
      let attempt: () => void;
      let enter: (() => void) | undefined;
      if (editorOpen) {
        await user.click(newRecipe);
        const editor = await screen.findByTestId("recipe-quick-create");
        const title = within(editor).getByLabelText("Recipe name");
        await user.type(title, "Do not orphan this recipe");
        attempt = handler<() => void>(
          within(editor).getByRole("button", { name: "Save recipe" }),
          "onClick",
        );
        const onKeyDown = handler<
          (event: { key: string; preventDefault: () => void }) => void
        >(title, "onKeyDown");
        enter = () => onKeyDown({ key: "Enter", preventDefault: jest.fn() });
      } else {
        attempt = handler<() => void>(newRecipe, "onClick");
      }
      const original = fetchMock.getMockImplementation()!;
      let resolve!: (response: Response) => void;
      fetchMock.mockImplementation((input, init) => {
        if (String(input).startsWith("/api/meals") && init?.method === method) {
          calls.push({
            url: String(input),
            method,
            body: init.body ? JSON.parse(String(init.body)) : undefined,
          });
          return new Promise<Response>((done) => {
            resolve = done;
          });
        }
        return original(input, init);
      });
      // Begin the meal mutation, then invoke pre-mutation recipe handlers
      // in the same batch: state/disabled props cannot protect this ordering.
      await act(async () => {
        if (method === "DELETE") {
          handler<() => void>(
            within(dialog).getByRole("button", { name: "Delete" }),
            "onClick",
          )();
        } else {
          dialog
            .querySelector("form")!
            .dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            );
        }
        attempt();
        enter?.();
      });
      expect(
        calls.filter(
          (c) => c.url.startsWith("/api/meals") && c.method !== "GET",
        ),
      ).toHaveLength(1);
      expect(
        calls.filter((c) => c.url === "/api/recipes" && c.method === "POST"),
      ).toHaveLength(0);
      if (editorOpen) {
        expect(await screen.findByTestId("recipe-quick-create")).toHaveProperty(
          "disabled",
          true,
        );
        await user.click(
          within(dialog).getByRole("button", { name: "Save recipe" }),
        );
      } else {
        expect(screen.queryByTestId("recipe-quick-create")).toBeNull();
        expect(newRecipe).toHaveProperty("disabled", true);
        await user.click(newRecipe);
        expect(screen.queryByTestId("recipe-quick-create")).toBeNull();
      }
      expect(
        calls.filter((c) => c.url === "/api/recipes" && c.method === "POST"),
      ).toHaveLength(0);
      await act(async () => {
        resolve({
          ok: true,
          status: 200,
          json: async () =>
            method === "POST" ? { mealId: "created_fixture" } : {},
        } as Response);
      });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );
  it("blocks owning meal dismissal and submission while inline recipe creation is pending", async () => {
    const user = userEvent.setup();
    const { calls, fetchMock } = setup({ meals: [dinnerA] });
    await user.click(await screen.findByTestId("meal-row"));
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: "New recipe" }),
    );
    await user.type(
      within(await screen.findByTestId("recipe-quick-create")).getByLabelText(
        "Recipe name",
      ),
      "Inline soup",
    );
    const original = fetchMock.getMockImplementation()!;
    let resolve!: (response: Response) => void;
    fetchMock.mockImplementation((input, init) => {
      if (String(input) === "/api/recipes" && init?.method === "POST") {
        calls.push({
          url: String(input),
          method: "POST",
          body: JSON.parse(String(init.body)),
        });
        return new Promise<Response>((done) => {
          resolve = done;
        });
      }
      return original(input, init);
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Save recipe" }),
    );
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Save",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Close" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    // A form submit event must also be guarded (not just the button).
    await act(async () => {
      dialog
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
    });
    expect(
      calls.filter((c) => c.url.startsWith("/api/meals") && c.method !== "GET"),
    ).toHaveLength(0);
    await act(async () => {
      resolve({
        ok: true,
        status: 201,
        json: async () => ({
          recipe: { ...LASAGNA, id: "inline", title: "Inline soup" },
        }),
      } as Response);
    });
    expect(
      (
        within(dialog).getByRole("button", {
          name: "Save",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    expect(
      (within(dialog).getByLabelText("Recipe (optional)") as HTMLSelectElement)
        .value,
    ).toBe("inline");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1),
    );
    expect(calls.find((c) => c.method === "PATCH")?.body).toMatchObject({
      recipe_id: "inline",
    });
    expect(
      calls.filter((c) => c.url === "/api/recipes" && c.method === "POST"),
    ).toHaveLength(1);
  });
  it.each(["save", "delete", "undo"])(
    "refreshes the selected week after deferred %s completes across navigation",
    async (action) => {
      window.history.replaceState({}, "", "/dashboard/meals?start=2026-12-01");
      const user = userEvent.setup();
      const { calls, fetchMock } = setup({
        meals: [{ ...dinnerA, date: "2026-12-01T00:00:00.000Z" }],
      });
      await user.click(await screen.findByTestId("meal-row"));
      const dialog = await screen.findByRole("dialog");
      if (action === "undo") {
        await user.click(
          within(dialog).getByRole("button", { name: "Delete" }),
        );
        await screen.findByTestId("undo-toast");
      }
      const original = fetchMock.getMockImplementation()!;
      let resolveMutation!: (response: Response) => void;
      let resolveWindow!: (response: Response) => void;
      const selectedMeal = { ...dinnerB, date: "2026-12-08T00:00:00.000Z" };
      let selectedReads = 0;
      fetchMock.mockImplementation(async (input, init) => {
        const url = String(input);
        if (
          init?.method ===
          (action === "save"
            ? "PATCH"
            : action === "delete"
              ? "DELETE"
              : "POST")
        ) {
          return new Promise<Response>((resolve) => {
            resolveMutation = resolve;
          });
        }
        if (url === "/api/meals?start=2026-12-08&end=2026-12-15&limit=100") {
          calls.push({ url, method: "GET", body: undefined });
          if (++selectedReads === 1)
            return new Promise<Response>((resolve) => {
              resolveWindow = resolve;
            });
          return {
            ok: true,
            json: async () => mealPage([selectedMeal]),
          } as Response;
        }
        return original(input, init);
      });
      const selectNextWeek = async () => {
        await act(async () => {
          window.history.pushState({}, "", "/dashboard/meals?start=2026-12-08");
          window.dispatchEvent(new PopStateEvent("popstate"));
        });
        await waitFor(() => expect(selectedReads).toBe(1));
      };
      // Undo is retained from week A, but is clicked only after week B is selected.
      if (action === "undo") await selectNextWeek();
      await user.click(
        action === "undo"
          ? within(screen.getByTestId("undo-toast")).getByRole("button", {
              name: "Undo",
            })
          : within(dialog).getByRole("button", {
              name: action === "save" ? "Save" : "Delete",
            }),
      );
      if (action !== "undo") await selectNextWeek();
      const readsBefore = calls.filter((c) =>
        c.url.startsWith("/api/meals?"),
      ).length;
      await act(async () => {
        resolveMutation({
          ok: true,
          json: async () =>
            action === "undo" ? { mealId: "restored_fixture" } : {},
        } as Response);
      });
      await waitFor(() =>
        expect(
          calls.filter((c) => c.url.startsWith("/api/meals?")).length,
        ).toBeGreaterThan(readsBefore),
      );
      expect(
        calls.filter((c) => c.url.startsWith("/api/meals?")).at(-1)?.url,
      ).toBe("/api/meals?start=2026-12-08&end=2026-12-15&limit=100");
      expect((await screen.findByTestId("meal-row")).textContent).toContain(
        "Green salad",
      );
      await act(async () => {
        resolveWindow({
          ok: true,
          json: async () => mealPage([]),
        } as Response);
      });
      expect(screen.getByTestId("meal-row").textContent).toContain(
        "Green salad",
      );
      expect(
        screen.getAllByTestId("meal-day")[0].getAttribute("data-day"),
      ).toBe("2026-12-08");
    },
  );

  it("keeps the cook untouched if household members cannot load", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [{ ...dinnerA, cook_id: "cook_a" }],
      membersStatus: 500,
    });
    await user.click(within(await todayCard()).getByTestId("meal-row"));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(
      "Could not load cooks. The current assignment will be kept.",
    );
    expect(within(dialog).getByLabelText("Cook (optional)")).toHaveProperty(
      "disabled",
      true,
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        id: "meal_a",
        date: today,
        meal_type: "dinner",
        recipe_name: "Tacos",
        notes: null,
      }),
    );
  });

  it("adds the minimum servings without requiring a recipe or cook", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [] });
    await user.click(
      within(await todayCard()).getByRole("button", { name: /Other meals/ }),
    );
    await user.click(
      within(await todayCard()).getByRole("button", {
        name: /^Add lunch Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Servings (optional)"), "1");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        date: today,
        meal_type: "lunch",
        recipe_name: "",
        servings: 1,
      }),
    );
  });
  it("does not let a slower previous window replace the selected week", async () => {
    window.history.replaceState({}, "", "/dashboard/meals?start=2026-12-01");
    const user = userEvent.setup();
    const { fetchMock } = setup({
      meals: [{ ...dinnerA, date: "2026-12-15T00:00:00.000Z" }],
    });
    await screen.findAllByTestId("meal-day");
    let resolve!: (response: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    await user.click(screen.getByRole("button", { name: "Next week" }));
    await user.click(screen.getByRole("button", { name: "Next week" }));
    expect(await screen.findByTestId("meal-row")).toBeTruthy();
    await act(async () => {
      resolve({ ok: true, json: async () => mealPage([]) } as Response);
    });
    expect(screen.getByTestId("meal-row").textContent).toContain("Tacos");
  });
  it("clears cook and servings explicitly while unlinking preserves the snapshot and clears notes", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [
        {
          ...dinnerA,
          cook_id: "cook_a",
          servings: 4,
          notes: "Old note",
          recipe_id: LASAGNA.id,
          recipe: LASAGNA,
        },
      ],
    });
    await user.click(within(await todayCard()).getByTestId("meal-row"));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("option", { name: "Alex" });
    await user.selectOptions(
      within(dialog).getByLabelText("Cook (optional)"),
      "",
    );
    await user.clear(within(dialog).getByLabelText("Servings (optional)"));
    await user.clear(within(dialog).getByLabelText("Notes (optional)"));
    await user.selectOptions(
      within(dialog).getByLabelText("Recipe (optional)"),
      "",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        id: "meal_a",
        date: today,
        meal_type: "dinner",
        recipe_name: "Tacos",
        notes: null,
        recipe_id: null,
        cook_id: null,
        servings: null,
      }),
    );
  });

  it.each(["0", "101", "1.5"])(
    "rejects invalid servings %s before sending a mutation",
    async (value) => {
      const user = userEvent.setup();
      const { calls } = setup({ meals: [dinnerA] });
      await user.click(within(await todayCard()).getByTestId("meal-row"));
      const dialog = await screen.findByRole("dialog");
      await user.type(
        within(dialog).getByLabelText("Servings (optional)"),
        value,
      );
      await user.click(within(dialog).getByRole("button", { name: "Save" }));
      expect(calls.some((c) => c.method === "PATCH")).toBe(false);
      expect(screen.getByRole("dialog")).toBeTruthy();
    },
  );

  it("omits unchanged cook and servings when editing just the name", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [{ ...dinnerA, cook_id: "cook_a", servings: 4 }],
    });
    await user.click(within(await todayCard()).getByTestId("meal-row"));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        id: "meal_a",
        date: today,
        meal_type: "dinner",
        recipe_name: "Tacos",
        notes: null,
      }),
    );
  });

  it.each(["2026-03-08", "2026-11-01"])(
    "keeps seven local date-only days over DST from %s",
    async (start) => {
      window.history.replaceState({}, "", `/dashboard/meals?start=${start}`);
      const { calls } = setup({ meals: [] });
      const cards = await screen.findAllByTestId("meal-day");
      expect(cards).toHaveLength(7);
      expect(cards[0].getAttribute("data-day")).toBe(start);
      const end = start === "2026-03-08" ? "2026-03-15" : "2026-11-08";
      expect(
        calls.some(
          (c) => c.url === `/api/meals?start=${start}&end=${end}&limit=100`,
        ),
      ).toBe(true);
    },
  );

  it("keeps the week-only Add meal action out of Bulk cooking", async () => {
    window.history.replaceState({}, "", "/dashboard/meals?view=bulk");
    setup({ meals: [] });
    await screen.findByTestId("bulk-cooking-panel");
    expect(screen.queryByRole("button", { name: /^Add meal$/i })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Plan a prep session" }),
    ).toHaveProperty("disabled", true);
  });

  it.each(["9999-12-25", "9999-12-28", "0099-12-25", "2026-02-31"])(
    "shows an explicit unsupported complete week for URL start %s without fetching a fallback",
    async (start) => {
      window.history.replaceState(
        {},
        "",
        `/dashboard/meals?start=${start}&keep=yes`,
      );
      const user = userEvent.setup();
      const { calls } = setup({ meals: [] });
      expect(await screen.findByRole("alert")).toHaveProperty(
        "textContent",
        expect.stringContaining("Choose a supported seven-day week"),
      );
      expect(calls.some((c) => c.url.startsWith("/api/meals?"))).toBe(false);
      expect(screen.queryByTestId("meal-day")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Previous week" }),
      ).toHaveProperty("disabled", true);
      expect(screen.getByRole("button", { name: "Next week" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(
        screen.getByRole("button", { name: /^Add meal$/i }),
      ).toHaveProperty("disabled", true);
      await user.click(screen.getByRole("button", { name: "Current week" }));
      await todayCard();
      expect(new URLSearchParams(window.location.search).has("start")).toBe(
        false,
      );
      expect(new URLSearchParams(window.location.search).get("keep")).toBe(
        "yes",
      );
    },
  );

  it.each([
    ["0100-01-01", "0100-01-08", "Previous week"],
    ["9999-12-24", "9999-12-31", "Next week"],
  ])(
    "fetches the full supported boundary week %s and disables %s navigation",
    async (start, end, blocked) => {
      window.history.replaceState({}, "", `/dashboard/meals?start=${start}`);
      const user = userEvent.setup();
      const { calls } = setup({ meals: [] });
      const cards = await screen.findAllByTestId("meal-day");
      expect(cards).toHaveLength(7);
      expect(cards[0].getAttribute("data-day")).toBe(start);
      expect(
        calls.filter((c) => c.url.startsWith("/api/meals?")).map((c) => c.url),
      ).toEqual([`/api/meals?start=${start}&end=${end}&limit=100`]);
      const button = screen.getByRole("button", { name: blocked });
      expect(button).toHaveProperty("disabled", true);
      await user.click(button);
      expect(new URLSearchParams(window.location.search).get("start")).toBe(
        start,
      );
    },
  );

  it("sets nullable servings on the second meal without changing its recipe snapshot or notes", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [
        dinnerA,
        {
          ...dinnerB,
          servings: 6,
          cook_id: "cook_a",
          notes: "No onions",
          recipe_id: LASAGNA.id,
          recipe: LASAGNA,
        },
      ],
    });
    const card = await todayCard();
    await user.click(within(card).getAllByTestId("meal-row")[1]);
    const dialog = await screen.findByRole("dialog");
    const servings = within(dialog).getByLabelText("Servings (optional)");
    expect(servings).toHaveProperty("value", "6");
    await user.clear(servings);
    await user.type(servings, "100");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
        id: "meal_b",
        date: today,
        meal_type: "dinner",
        recipe_name: "Green salad",
        notes: "No onions",
        servings: 100,
      }),
    );
  });

  it("assigns a household cook when adding a free-text snack", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [] });
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    await user.click(
      within(card).getByRole("button", {
        name: /^Add snack Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("option", { name: "Sam" });
    await user.selectOptions(
      within(dialog).getByLabelText("Cook (optional)"),
      "cook_b",
    );
    await user.type(within(dialog).getByLabelText("Recipe name"), "Apples");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
        date: today,
        meal_type: "snack",
        recipe_name: "Apples",
        cook_id: "cook_b",
      }),
    );
  });

  it("navigates URL-backed seven-day windows and returns to the viewer current week", async () => {
    // A past week over New Year, so it can never be the week the test runs in.
    window.history.replaceState(
      {},
      "",
      "/dashboard/meals?start=2020-12-28&keep=yes",
    );
    const user = userEvent.setup();
    const { calls } = setup({ meals: [] });
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url === "/api/meals?start=2020-12-28&end=2021-01-04&limit=100",
        ),
      ).toBe(true),
    );
    expect(
      (await screen.findAllByTestId("meal-day"))[0].getAttribute("data-day"),
    ).toBe("2020-12-28");
    expect(screen.queryByText("Today")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.url === "/api/meals?start=2021-01-04&end=2021-01-11&limit=100",
        ),
      ).toBe(true),
    );
    expect(new URLSearchParams(window.location.search).get("start")).toBe(
      "2021-01-04",
    );
    expect(new URLSearchParams(window.location.search).get("keep")).toBe("yes");
    await user.click(screen.getByRole("button", { name: "Previous week" }));
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get("start")).toBe(
        "2020-12-28",
      ),
    );
    await user.click(screen.getByRole("button", { name: "Current week" }));
    await todayCard();
    expect(new URLSearchParams(window.location.search).has("start")).toBe(
      false,
    );
  });

  it("links to the food inventory when it is on (#263)", async () => {
    setup({ meals: [] });
    const link = await screen.findByRole("link", {
      name: "What's in the fridge",
    });
    expect(link.getAttribute("href")).toBe("/dashboard/inventory");
  });

  it("shows every meal in a slot, each editable and deletable (gap 2.4.1)", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [dinnerA, dinnerB] });
    const card = await todayCard();
    const rows = within(card).getAllByTestId("meal-row");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Tacos"),
      expect.stringContaining("Green salad"),
    ]);
    // One "add another" control for the slot, named for the meal type and day.
    expect(
      within(card).getAllByRole("button", { name: /^Add another dinner,/ }),
    ).toHaveLength(1);

    await user.click(rows[1]);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText("Recipe name")).toHaveProperty(
      "value",
      "Green salad",
    );
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "DELETE")).toBe(true),
    );
    expect(calls.find((c) => c.method === "DELETE")!.url).toBe(
      "/api/meals/meal_b?id=meal_b&expected_user_id=fixture_parent&expected_family_id=fixture_family&expected_generation=0",
    );
    // Undo over confirm (#269): no confirm dialog; Undo re-creates the meal.
    expect(window.confirm).not.toHaveBeenCalled();
    const toast = await screen.findByTestId("undo-toast");
    expect(toast.textContent).toContain("Deleted Green salad");
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(
        calls.some((c) => c.url === "/api/meals/create" && c.method === "POST"),
      ).toBe(true),
    );
    expect(
      calls.find((c) => c.url === "/api/meals/create" && c.method === "POST")!
        .body,
    ).toEqual({
      protocol: "herewoven.meal-create.v1",
      expected_user_id: "fixture_parent",
      expected_family_id: "fixture_family",
      issued_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      date: today,
      meal_type: "dinner",
      recipe_name: "Green salad",
    });
  });

  it("reconciles a committed delete with a lost response and keeps Undo", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [dinnerB],
      deleteResponse: "abort",
      // First exact read captures the original owner; the second proves the
      // meal is absent under that same owner after the lost DELETE response.
      deleteRead: [
        { status: 200 },
        {
          status: 200,
          body: {
            state: "missing",
            meal: { id: "meal_b" },
            context: {
              userId: "fixture_parent",
              familyId: "fixture_family",
              generation: 0,
            },
          },
        },
      ],
    });
    const card = await todayCard();
    await user.click(within(card).getByTestId("meal-row"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    const toast = await screen.findByTestId("undo-toast");
    expect(toast.textContent).toContain("Deleted Green salad");
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
    expect(
      calls.some(
        (call) =>
          call.method === "GET" &&
          call.url.includes("expected_user_id=fixture_parent") &&
          call.url.includes("expected_family_id=fixture_family") &&
          call.url.includes("expected_generation=0"),
      ),
    ).toBe(true);

    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.url === "/api/meals/create" && call.method === "POST",
        ),
      ).toBe(true),
    );
  });

  it("closes an already-gone meal without offering Undo", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [dinnerB], deleteResponse: 404 });
    await user.click(within(await todayCard()).getByTestId("meal-row"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      await screen.findByText("Green salad was already removed."),
    ).toBeVisible();
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("keeps a genuinely unknown delete explicit and does not retry DELETE", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [dinnerB],
      deleteResponse: "network",
      // Capture succeeds; reconciliation is unavailable.
      deleteRead: [{ status: 200 }, { status: 503 }],
    });
    const card = await todayCard();
    await user.click(within(card).getByTestId("meal-row"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    expect(
      await screen.findByText(/couldn't confirm deleting Green salad/i),
    ).toBeVisible();
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    const deletes = calls.filter((call) => call.method === "DELETE");
    expect(deletes).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Check deletion" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1),
    );
  });

  it("does not turn a legacy or malformed 404 into an Undo", async () => {
    const user = userEvent.setup();
    const { calls } = setup({
      meals: [dinnerB],
      deleteResponse: "network",
      deleteRead: [
        { status: 200 },
        { status: 404, body: { error: "Meal not found" } },
      ],
    });
    await user.click(within(await todayCard()).getByTestId("meal-row"));
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Delete",
      }),
    );

    expect(
      await screen.findByText(/couldn't confirm deleting Green salad/i),
    ).toBeVisible();
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    expect(calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("edits the second meal of a slot with the old free-text body (no recipe_id)", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [dinnerA, dinnerB] });
    const card = await todayCard();
    await user.click(within(card).getAllByTestId("meal-row")[1]);
    const dialog = await screen.findByRole("dialog");
    const name = within(dialog).getByLabelText("Recipe name");
    await user.clear(name);
    await user.type(name, "Caesar salad");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toBe("/api/meals/meal_b");
    expect(patch.body).toEqual({
      id: "meal_b",
      date: today,
      meal_type: "dinner",
      recipe_name: "Caesar salad",
      notes: null,
    });
  });

  it("clears notes when they are emptied on edit (sends null, not nothing)", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [{ ...dinnerA, notes: "Extra cheese" }] });
    const card = await todayCard();
    await user.click(within(card).getAllByTestId("meal-row")[0]);
    const dialog = await screen.findByRole("dialog");
    const notes = within(dialog).getByLabelText("Notes (optional)");
    expect((notes as HTMLTextAreaElement).value).toBe("Extra cheese");
    await user.clear(notes);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual(
      expect.objectContaining({ id: "meal_a", notes: null }),
    );
  });

  it("keeps edited notes when they are changed", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [{ ...dinnerA, notes: "Extra cheese" }] });
    const card = await todayCard();
    await user.click(within(card).getAllByTestId("meal-row")[0]);
    const dialog = await screen.findByRole("dialog");
    const notes = within(dialog).getByLabelText("Notes (optional)");
    await user.clear(notes);
    await user.type(notes, "No onions");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual(
      expect.objectContaining({ notes: "No onions" }),
    );
  });

  it("moves focus into the meal dialog, and Escape closes it and returns focus", async () => {
    const user = userEvent.setup();
    setup({ meals: [] });
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    const opener = within(card).getByRole("button", {
      name: /^Add breakfast Nothing planned ?,/i,
    });
    await user.click(opener);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("adds a free-text meal from an empty slot exactly as before", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [] });
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    await user.click(
      within(card).getByRole("button", {
        name: /^Add breakfast Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Recipe name"), "Porridge");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({
      date: today,
      meal_type: "breakfast",
      recipe_name: "Porridge",
    });
  });

  it("adds a meal with a recipe: the name fills from the recipe and recipe_id is sent", async () => {
    const user = userEvent.setup();
    const { calls } = setup({ meals: [] });
    const card = await todayCard();
    await user.click(
      within(card).getByRole("button", {
        name: /^Add dinner Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", { name: /^(Saved|Search saved recipes)$/ }),
    );
    const picker = within(dialog).getByLabelText("Recipe (optional)");
    await within(dialog).findByRole("option", { name: "Veggie lasagna" });
    await user.selectOptions(picker, "r_lasagna");
    expect(within(dialog).getByLabelText("Recipe name")).toHaveProperty(
      "value",
      "Veggie lasagna",
    );
    expect(
      within(dialog)
        .getByRole("link", { name: "View recipe" })
        .getAttribute("href"),
    ).toBe(`/dashboard/meals/recipes/r_lasagna?start=${today}`);
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "POST")).toBe(true),
    );
    expect(calls.find((c) => c.method === "POST")!.body).toMatchObject({
      date: today,
      meal_type: "dinner",
      recipe_name: "Veggie lasagna",
      recipe_id: "r_lasagna",
      servings: 6,
    });
    const confirmation = await screen.findByTestId("meal-confirmation");
    expect(
      within(confirmation).getByRole("heading", { name: "Meal planned" }),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes("from-recipe"))).toBe(false);
    await user.click(
      within(confirmation).getByRole("button", { name: "Review groceries" }),
    );
    await waitFor(() =>
      expect(
        calls.some(
          (c) =>
            c.method === "GET" &&
            c.url ===
              "/api/lists/items/from-recipe/review?recipeId=r_lasagna&mealId=new",
        ),
      ).toBe(true),
    );
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("shows the linked recipe and prep time on the meal row, and can unlink it", async () => {
    const user = userEvent.setup();
    const linked = {
      ...dinnerA,
      recipe_name: "Veggie lasagna",
      recipe_id: LASAGNA.id,
      recipe: LASAGNA,
    };
    const { calls } = setup({ meals: [linked] });
    const card = await todayCard();
    const row = within(card).getByTestId("meal-row");
    expect(row.textContent).toContain("Dinner · Recipe · 25 min prep");
    await user.click(row);
    const dialog = await screen.findByRole("dialog");
    await user.selectOptions(
      within(dialog).getByLabelText("Recipe (optional)"),
      "",
    );
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === "PATCH")).toBe(true),
    );
    expect(calls.find((c) => c.method === "PATCH")!.body).toMatchObject({
      recipe_id: null,
      recipe_name: "Veggie lasagna",
    });
  });

  it.each([4, null])(
    "disables groceries while servings differ from the saved value %s",
    async (savedServings) => {
      const user = userEvent.setup();
      const { calls } = setup({
        meals: [
          {
            ...dinnerA,
            servings: savedServings,
            recipe_id: LASAGNA.id,
            recipe: LASAGNA,
          },
        ],
      });
      await user.click(within(await todayCard()).getByTestId("meal-row"));
      const dialog = await screen.findByRole("dialog");
      expect(
        within(dialog).getByRole("button", {
          name: "Add ingredients to groceries",
        }),
      ).toHaveProperty("disabled", false);
      const servings = within(dialog).getByLabelText("Servings (optional)");
      await user.clear(servings);
      await user.type(servings, "100");
      const groceries = within(dialog).getByRole("button", {
        name: "Add ingredients to groceries",
      });
      expect(groceries).toHaveProperty("disabled", true);
      expect(
        within(dialog).getByText(
          "Save servings before adding ingredients to groceries.",
        ),
      ).toBeTruthy();
      await user.click(groceries);
      expect(calls.some((c) => c.url === "/api/lists/items/from-recipe")).toBe(
        false,
      );
      await user.clear(servings);
      if (savedServings !== null)
        await user.type(servings, String(savedServings));
      expect(
        within(dialog).getByRole("button", {
          name: "Add ingredients to groceries",
        }),
      ).toHaveProperty("disabled", false);
    },
  );

  it('offers "Add to groceries" only for the saved recipe link, not an unsaved picker change', async () => {
    const user = userEvent.setup();
    const linked = {
      ...dinnerA,
      recipe_name: "Veggie lasagna",
      recipe_id: LASAGNA.id,
      recipe: LASAGNA,
    };
    setup({ meals: [linked] });
    const card = await todayCard();
    await user.click(within(card).getByTestId("meal-row"));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("button", {
        name: "Add ingredients to groceries",
      }),
    ).toBeTruthy();
    await user.selectOptions(
      within(dialog).getByLabelText("Recipe (optional)"),
      "",
    );
    expect(
      within(dialog).queryByRole("button", {
        name: "Add ingredients to groceries",
      }),
    ).toBeNull();
  });

  it("shows an error state with a working retry", async () => {
    const user = userEvent.setup();
    const { fetchMock } = setup({ meals: [], mealsStatus: 500 });
    expect(await screen.findByText("Could not load meals")).toBeTruthy();
    const before = fetchMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before),
    );
  });

  it("writes the meal type in text on empty slots (not icon-only)", async () => {
    const user = userEvent.setup();
    setup({ meals: [] });
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    for (const label of ["Breakfast", "Lunch", "Dinner", "Snack"]) {
      expect(within(card).getByText(label)).toBeTruthy();
    }
    expect(within(card).getAllByText("Nothing planned")).toHaveLength(4);
  });

  it('shows one empty state for an empty week: the days, not an extra "No meals planned yet"', async () => {
    setup({ meals: [] });
    await todayCard();
    expect(screen.getAllByTestId("meal-day")).toHaveLength(7);
    expect(screen.queryByText("No meals planned yet")).toBeNull();
    expect(document.querySelector("img[data-brand-illustration]")).toBeNull();
  });

  it("shows the server's reason inline when a create fails and keeps the dialog open", async () => {
    const user = userEvent.setup();
    setup({
      meals: [],
      saveError: { status: 400, error: "Recipe name is too long" },
    });
    const card = await todayCard();
    await user.click(within(card).getByRole("button", { name: /Other meals/ }));
    await user.click(
      within(card).getByRole("button", {
        name: /^Add breakfast Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("Recipe name"), "Porridge");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Recipe name is too long")).toBeTruthy();
    expect(screen.getAllByText("Recipe name is too long")).toHaveLength(1);
    expect(screen.queryByText("Couldn't add the meal")).toBeNull();
    expect(window.alert).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("says to check the connection when a save cannot reach the server", async () => {
    const user = userEvent.setup();
    const { fetchMock } = setup({ meals: [dinnerA] });
    const card = await todayCard();
    await user.click(within(card).getByTestId("meal-row"));
    const dialog = await screen.findByRole("dialog");
    fetchMock.mockImplementationOnce(async () => {
      throw new TypeError("Failed to fetch");
    });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn't save the meal")).toBeTruthy();
    expect(
      screen.getByText("Check your connection and try again."),
    ).toBeTruthy();
    expect(window.alert).not.toHaveBeenCalled();
  });
});

test.each([false, true])(
  "reviewed online recipe plans the selected slot; lost meal response: %s",
  async (loseMealResponse) => {
    const user = userEvent.setup();
    const { calls, fetchMock } = setup({ meals: [] });
    const original = fetchMock.getMockImplementation()!;
    const owner = {
      protocol: "herewoven.recipe-owner.v1",
      actorId: "fixture-parent",
      familyId: "fixture-family",
      role: "parent",
      generation: 0,
    };
    const source = "https://www.bbcgoodfood.com/recipes/fixture-soup";
    const mealRequests: RequestInit[] = [];
    const imported = {
      id: "imported-soup",
      title: "Fixture soup",
      prep_time: 5,
      cook_time: 20,
      servings: 4,
      source_url: source,
    };
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input),
        method = init?.method ?? "GET";
      if (url === "/api/meals/create" && method === "POST") {
        mealRequests.push(init!);
        if (loseMealResponse && mealRequests.length === 1) {
          calls.push({ url, method, body: JSON.parse(String(init?.body)) });
          throw new TypeError("Response lost after commit");
        }
      }
      let body: unknown;
      if (url === "/api/recipes/discover")
        body = {
          results: [
            { title: "Fixture soup", url: source, source: "BBC Good Food" },
          ],
        };
      else if (url === "/api/recipes/preview")
        body = {
          recipe: {
            title: "Fixture soup",
            description: "",
            source,
            ingredientLines: ["2 carrots"],
            instructions: "Cook gently.",
            prep_time: 5,
            cook_time: 20,
            servings: 4,
            reviewIssues: [],
          },
        };
      else if (url === "/api/recipes" && method === "POST")
        body = { recipe: imported };
      else return original(input, init);
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          "X-Herewoven-Recipe-Owner": JSON.stringify(owner),
        }),
        json: async () => body,
      } as Response;
    });
    await user.click(
      within(await todayCard()).getByRole("button", {
        name: /^Add dinner Nothing planned ?,/i,
      }),
    );
    const dialog = await screen.findByRole("dialog");
    if (loseMealResponse) {
      await user.type(
        within(dialog).getByLabelText("Recipe name"),
        "Family soup night",
      );
      const portions = within(dialog).getByLabelText("Servings (optional)");
      await user.clear(portions);
      await user.type(portions, "2");
    }
    // A new meal opens on Quick meal; online discovery is one tap away.
    await user.click(within(dialog).getByRole("button", { name: "Find online" }));
    await user.type(
      await within(dialog).findByRole("searchbox", {
        name: "What would you like to cook?",
      }),
      "soup{Enter}",
    );
    const result = (await within(dialog).findByText("Fixture soup")).closest(
      "li",
    )!;
    await user.click(
      within(result).getByRole("button", { name: "Preview recipe" }),
    );
    await user.click(
      await within(dialog).findByRole("button", {
        name: "Review and save for this meal",
      }),
    );
    expect(within(dialog).queryByRole("button", { name: "Save" })).toBeNull();
    // A stale Enter/submit on the outer meal must not bypass recipe review.
    fireEvent.submit(dialog.querySelector("form")!);
    expect(
      calls.filter((c) => c.url === "/api/meals/create" && c.method === "POST"),
    ).toHaveLength(0);
    await user.click(
      await within(dialog).findByRole("button", { name: "Plan meal" }),
    );
    if (loseMealResponse) {
      await user.click(
        await within(dialog).findByRole("button", {
          name: "Check the same save",
        }),
      );
    }
    await screen.findByTestId("meal-confirmation");
    if (loseMealResponse) {
      expect(mealRequests).toHaveLength(2);
      expect(mealRequests[1].body).toBe(mealRequests[0].body);
      expect(new Headers(mealRequests[1].headers).get("Idempotency-Key")).toBe(
        new Headers(mealRequests[0].headers).get("Idempotency-Key"),
      );
    }
    const recipes = calls.filter(
      (c) => c.url === "/api/recipes" && c.method === "POST",
    );
    const meals = calls.filter(
      (c) => c.url === "/api/meals/create" && c.method === "POST",
    );
    expect(recipes).toHaveLength(1);
    expect(meals).toHaveLength(loseMealResponse ? 2 : 1);
    expect(recipes[0].body).toMatchObject({
      ingredients: [{ name: "carrots", amount: 2 }],
    });
    expect(meals[0].body).toMatchObject({
      date: today,
      meal_type: "dinner",
      recipe_id: imported.id,
      servings: loseMealResponse ? 2 : 4,
      recipe_name: loseMealResponse ? "Family soup night" : "Fixture soup",
    });
  },
);

test("empty slot starts with a typed quick meal and keeps saved recipes and discovery one tap away", async () => {
  const user = userEvent.setup();
  const { calls } = setup({ meals: [] });
  await user.click(
    within(await todayCard()).getByRole("button", {
      name: /^Add dinner Nothing planned ?,/i,
    }),
  );
  const dialog = await screen.findByRole("dialog");
  const name = within(dialog).getByLabelText("Recipe name");
  expect(name).toBeVisible();
  expect(
    within(dialog).getByRole("button", { name: "Quick meal" }),
  ).toHaveAttribute("aria-pressed", "true");
  expect(
    within(dialog).getByRole("button", { name: "Find online" }),
  ).toHaveAttribute("aria-pressed", "false");
  // Discovery is not loaded until it is chosen.
  expect(
    within(dialog).queryByRole("searchbox", {
      name: "What would you like to cook?",
    }),
  ).toBeNull();
  const date = within(dialog).getByLabelText("Date");
  expect(date).not.toBeVisible();
  await user.click(date.closest("details")!.querySelector("summary")!);
  expect(date).toBeVisible();
  expect(date).toHaveValue(today);
  await user.type(name, "Leftover soup");
  await user.click(within(dialog).getByRole("button", { name: "Saved" }));
  expect(name).not.toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Find online" }));
  const discovery = await within(dialog).findByRole("searchbox", {
    name: "What would you like to cook?",
  });
  expect(discovery).toBeVisible();
  expect(name).not.toBeVisible();
  await user.click(within(dialog).getByRole("button", { name: "Quick meal" }));
  expect(discovery).not.toBeVisible();
  expect(name).toHaveValue("Leftover soup");
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(
      calls.filter((c) => c.url === "/api/meals/create" && c.method === "POST"),
    ).toHaveLength(1),
  );
  expect(
    calls.find((c) => c.url === "/api/meals/create" && c.method === "POST")!
      .body,
  ).toMatchObject({
    date: today,
    meal_type: "dinner",
    recipe_name: "Leftover soup",
  });
});
