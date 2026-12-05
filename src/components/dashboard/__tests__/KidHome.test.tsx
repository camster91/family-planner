/**
 * @jest-environment jsdom
 */
// Kid home: "Today's Missions" are the child's open chores due on their local
// today (recurring chores keep future copies, so status alone is not enough),
// earlier open chores sit in their own small group, tomorrow's are a read-only
// peek, and a reward claim updates the XP ring and is not offered again.
import * as React from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import KidHome from "../KidHome";
import { ToastProvider } from "@/components/ui/toast";
import { FeaturesProvider } from "@/components/providers/features-provider";
import { defaultFeatures } from "@/lib/features";
import { isValidIdempotencyKey } from "@/lib/idempotency-key";
import { I18nProvider } from "@/i18n";

const refresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: jest.fn() }),
}));

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply[]> = {};
let calls: string[] = [];
let requestInits: RequestInit[] = [];

// jsdom has no media playback; keep the real chore UI and mock only that platform gap.
beforeAll(() => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterAll(() => jest.restoreAllMocks());
afterEach(() => jest.useRealTimers());

beforeEach(() => {
  jest
    .useFakeTimers({ advanceTimers: true })
    .setSystemTime(new Date(2026, 9, 6, 12));
  replies = {};
  calls = [];
  requestInits = [];
  refresh.mockClear();
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push(url);
    requestInits.push(init ?? {});
    const next = replies[url]?.shift() ?? {
      status: 200,
      body: { success: true },
    };
    return {
      ok: next.status < 300,
      status: next.status,
      json: async () => next.body ?? {},
    } as Response;
  }) as unknown as typeof fetch;
});

// Date-only values are stored at UTC midnight of the local calendar day.
const pad = (n: number) => String(n).padStart(2, "0");
function day(offset: number): string {
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T00:00:00.000Z`;
}

type C = {
  verified_notes?: string | null;
  id: string;
  title: string;
  status?: string;
  due_date: string;
  points?: number;
};
const chore = (c: C) => ({
  status: "pending",
  icon: null,
  routine: null,
  routine_order: null,
  ...c,
});

function renderHome(
  chores: C[],
  extra: Partial<React.ComponentProps<typeof KidHome>> = {},
  locale: "en" | "es" = "en",
) {
  const { user: extraUser, ...rest } = extra;
  return render(
    <I18nProvider locale={locale}>
      <FeaturesProvider
        initial={{ ...defaultFeatures(), gamification: true, rewards: true }}
      >
        <ToastProvider>
          <KidHome
            user={{
              id: "kid-1",
              family_id: "family-1",
              name: "Casey",
              role: "child",
              ...extraUser,
            }}
            chores={chores.map(chore)}
            events={[]}
            rewards={[]}
            {...rest}
          />
        </ToastProvider>
      </FeaturesProvider>
    </I18nProvider>,
  );
}

const section = (heading: string) =>
  screen.getByText(heading).closest("section") as HTMLElement;

const claimedReward = (id: string, xp: number, extra: Record<string, unknown> = {}) => ({
  reward: {
    id,
    status: "claimed",
    claimed_by: "kid-1",
    family_id: "family-1",
    ...extra,
  },
  xp,
});

describe("KidHome missions by due day", () => {
  it("localizes child supporting copy while preserving household content", () => {
    renderHome(
      [
        { id: "today", title: "Tidy bedroom", due_date: day(0) },
        { id: "yesterday", title: "Water plants", due_date: day(-1) },
      ],
      {
        workPreviewLimited: true,
        events: [
          {
            id: "library",
            title: "Library",
            start_time: new Date(2026, 9, 6, 15, 0).toISOString(),
            location: "Town",
          },
        ],
      },
      "es",
    );

    expect(screen.getByRole("heading", { name: "¡Hola, Casey!" })).toBeTruthy();
    expect(screen.getByText(/Se muestra una parte de tus tareas/)).toBeTruthy();
    expect(screen.getByText("Misiones de hoy")).toBeTruthy();
    expect(screen.getByText("Pendientes")).toBeTruthy();
    expect(screen.getByText("Era para ayer")).toBeTruthy();
    expect(screen.getByText("Próximamente")).toBeTruthy();
    expect(screen.getByText("Nivel 1")).toBeTruthy();
    expect(screen.getByText("Tidy bedroom")).toBeTruthy();
    expect(screen.getByText("Water plants")).toBeTruthy();
    expect(screen.getByText("Library")).toBeTruthy();
    expect(screen.queryByText("Today's Missions")).toBeNull();
    expect(screen.queryByText("Still to do")).toBeNull();
    expect(screen.queryByText("Coming up")).toBeNull();
  });

  it("shows a translated, kid-friendly reason instead of the server's text", async () => {
    replies["/api/chores/complete"] = [
      { status: 500, body: { error: "server reason" } },
    ];
    renderHome([{ id: "today", title: "Tidy bedroom", due_date: day(0) }], {}, "es");

    await userEvent.click(screen.getByRole("button", { name: /Tidy bedroom/ }));
    expect(await screen.findByText("No se pudo marcar como hecha")).toBeTruthy();
    expect(screen.getByText("Inténtalo de nuevo.")).toBeTruthy();
    expect(screen.queryByText("server reason")).toBeNull();
  });

  it("explains a changed chore, even when the server sends its error as an object", async () => {
    replies["/api/chores/complete"] = [
      { status: 409, body: { error: { code: "ROUTINE_OCCURRENCE_UNAVAILABLE", message: "internal" } } },
    ];
    renderHome([{ id: "today", title: "Tidy bedroom", due_date: day(0) }]);

    await userEvent.click(screen.getByRole("button", { name: /Tidy bedroom/ }));
    expect(await screen.findByText("This chore just changed. Refresh to see it.")).toBeTruthy();
    expect(screen.queryByText("internal")).toBeNull();
  });

  it("localizes the completion recovery action", async () => {
    renderHome(
      [{ id: "today", title: "Tidy bedroom", due_date: day(0) }],
      {},
      "es",
    );

    await userEvent.click(screen.getByRole("button", { name: /Tidy bedroom/ }));
    expect(await screen.findByRole("button", { name: "Deshacer" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("localizes mission disclosure controls and empty state", async () => {
    renderHome(
      Array.from({ length: 5 }, (_, i) => ({
        id: `es-${i}`,
        title: `Tarea ${i + 1}`,
        due_date: day(0),
      })),
      {},
      "es",
    );

    const more = screen.getByRole("button", { name: "Mostrar más (2)" });
    await userEvent.click(more);
    expect(screen.getByRole("button", { name: "Mostrar menos" })).toBeTruthy();

    // The empty state is a separate render so the disclosure remains a real
    // interaction assertion rather than a combined fixture with two homes.
    cleanup();
    renderHome([], {}, "es");
    expect(screen.getByText("¡Todo listo por hoy!")).toBeTruthy();
    expect(screen.getByText("¡Disfruta tu día, campeón!")).toBeTruthy();
    expect(screen.queryByText("All done for today!")).toBeNull();
  });

  it("discloses a capped own-work preview rather than claiming everything is done", () => {
    renderHome([], { workPreviewLimited: true });
    expect(
      screen.getByText(
        "Showing a limited set of your chores. A parent can help you find any others.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("All done for today!")).toBeNull();
  });
  it.each([
    [0, "Today's Missions"],
    [-1, "Still to do"],
  ] as const)(
    "makes the fourth own chore reachable in %s day group",
    async (offset, heading) => {
      renderHome(
        Array.from({ length: 5 }, (_, i) => ({
          id: `c${i}`,
          title: `Job ${i + 1}`,
          due_date: day(offset),
        })),
      );
      const group = section(heading);
      expect(within(group).queryByText("Job 4")).toBeNull();
      const more = within(group).getByRole("button", { name: "Show more (2)" });
      expect(more.getAttribute("aria-expanded")).toBe("false");
      await userEvent.click(more);
      expect(more.getAttribute("aria-expanded")).toBe("true");
      await userEvent.click(
        within(group).getByRole("button", { name: /Job 4/ }),
      );
      expect(calls).toContain("/api/chores/complete");
      expect(within(group).getByText("Job 5")).toBeTruthy();
      expect(screen.queryByText("All done for today!")).toBeNull();
    },
  );
  it("shows the parent’s rejection reason on an ordinary mission until resubmission", async () => {
    renderHome([
      {
        id: "retry",
        title: "Tidy room",
        due_date: day(0),
        verified_notes: "Put the toys away",
      },
    ]);
    const row = within(section("Today's Missions")).getByRole("button", {
      name: /Tidy room/,
    });
    expect(within(row).getByText("Have another go")).toBeTruthy();
    expect(within(row).getByText("Put the toys away")).toBeTruthy();
    await userEvent.click(row);
    expect(within(row).queryByText("Put the toys away")).toBeNull();
  });
  it("keeps the greeting compact so the child’s next action is not pushed below a large avatar", () => {
    renderHome([{ id: "today", title: "Tidy bedroom", due_date: day(0) }]);
    expect(screen.getByRole("heading", { level: 1 }).className).toContain(
      "text-[30px]",
    );
    expect(screen.getByLabelText("Casey").className).toContain("w-14");
  });

  it("puts today’s actionable missions before optional points", () => {
    renderHome([{ id: "today", title: "Tidy bedroom", due_date: day(0) }]);
    const mission = section("Today's Missions");
    const level = screen.getByText("Level 1");
    expect(
      mission.compareDocumentPosition(level) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
  it("shows only today's chores as missions; a daily chore's future copies are not today's", () => {
    renderHome([
      { id: "d0", title: "Make bed", due_date: day(0) },
      { id: "d1", title: "Make bed", due_date: day(1) },
      { id: "d2", title: "Make bed", due_date: day(2) },
      { id: "d3", title: "Make bed", due_date: day(3) },
    ]);
    const missions = section("Today's Missions");
    expect(within(missions).getAllByText("Make bed")).toHaveLength(1);
    // Tomorrow's copy is a read-only peek, not a button.
    const tomorrow = section("Tomorrow");
    expect(within(tomorrow).getByText("Make bed")).toBeTruthy();
    expect(within(tomorrow).queryByRole("button")).toBeNull();
    expect(screen.queryByText("All done for today!")).toBeNull();
  });

  it('says "All done for today!" when only future chores are left', () => {
    renderHome([
      {
        id: "done",
        title: "Feed the fish",
        status: "verified",
        due_date: day(0),
      },
      { id: "d1", title: "Pack school bag", due_date: day(1) },
      { id: "d5", title: "Pack school bag", due_date: day(5) },
    ]);
    expect(screen.getByText("All done for today!")).toBeTruthy();
    expect(screen.queryByText("Today's Missions")).toBeNull();
    expect(
      within(section("Tomorrow")).getByText("Pack school bag"),
    ).toBeTruthy();
    // Later days are not listed at all.
    expect(screen.getAllByText("Pack school bag")).toHaveLength(1);
  });

  it('does not say "All done for today!" while earlier chores are still to do', () => {
    renderHome([{ id: "y", title: "Water plants", due_date: day(-1) }]);
    expect(screen.queryByText("All done for today!")).toBeNull();
    expect(screen.getByText("Nothing new today!")).toBeTruthy();
    expect(
      within(section("Still to do")).getByText("Water plants"),
    ).toBeTruthy();
  });

  it("greets the kid by first name, and a long name is not cut off", () => {
    renderHome([], {
      user: { name: "Maximiliana-Josephine Featherstonehaugh", role: "child" },
    });
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Hi, Maximiliana-Josephine!");
    expect(heading.className).not.toContain("truncate");
  });

  it("puts earlier open chores in their own group, labelled with when they were due, and still tickable", async () => {
    renderHome([
      {
        id: "today",
        title: "Tidy bedroom",
        status: "in_progress",
        due_date: day(0),
      },
      { id: "y", title: "Water plants", due_date: day(-1) },
      { id: "old", title: "Sort socks", status: "overdue", due_date: day(-4) },
      {
        id: "olddone",
        title: "Old done",
        status: "completed",
        due_date: day(-2),
      },
    ]);
    const missions = section("Today's Missions");
    expect(within(missions).getByText("Tidy bedroom")).toBeTruthy();
    expect(within(missions).queryByText("Water plants")).toBeNull();

    const earlier = section("Still to do");
    const rows = within(earlier).getAllByRole("button");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Water plants"),
      expect.stringContaining("Sort socks"),
    ]);
    expect(within(rows[0]).getByText("Was due yesterday")).toBeTruthy();
    expect(
      within(rows[1]).getByText(/^Was due [A-Z][a-z]{2} \d{1,2}$/),
    ).toBeTruthy();
    // Done and waiting for a parent: not an earlier mission, but no longer
    // lost either (owner review 2026-11-19).
    expect(within(earlier).queryByText("Old done")).toBeNull();
    expect(
      within(screen.getByTestId("kid-waiting")).getByText("Old done"),
    ).toBeTruthy();

    await userEvent.click(rows[0]);
    expect(calls).toContain("/api/chores/complete");
    expect(await within(rows[0]).findByText("You did it!")).toBeTruthy();
  });
});

describe("KidHome reward claim", () => {
  beforeEach(() => jest.useFakeTimers({ advanceTimers: true }));
  afterEach(() => jest.useRealTimers());

  it("does not show the parent-only family rewards link to a child", () => {
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
    });

    expect(screen.queryByRole("link", { name: "All family rewards" })).toBeNull();
  });

  it("keeps the family rewards link for a role allowed to open it", () => {
    renderHome([], {
      user: { name: "Cameron", role: "parent", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
    });

    expect(screen.getByRole("link", { name: "All family rewards" })).toHaveAttribute(
      "href",
      "/dashboard/rewards",
    );
  });

  it("updates the XP ring from the response, then drops the reward and refreshes", async () => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: claimedReward("r1", 30) },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [
        { id: "r1", name: "Movie night", cost: 50, status: "available" },
        { id: "r2", name: "Ice cream", cost: 40, status: "available" },
      ],
    });
    expect(screen.getByText("80")).toBeTruthy();

    await userEvent.click(screen.getAllByRole("button", { name: "Claim" })[0]);
    expect(await screen.findByText("You got it!")).toBeTruthy();
    expect(screen.getByText("30")).toBeTruthy();
    expect(screen.getByText("70 points to go!")).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    // The claimed reward is not offered again; the next one is. It stays
    // visible as claimed until a parent approves it (owner review 2026-11-19).
    const shelf = screen
      .getByText("Choose a reward")
      .closest("section") as HTMLElement;
    expect(within(shelf).queryByText("Movie night")).toBeNull();
    expect(
      within(screen.getByTestId("kid-claimed-rewards")).getByText(
        "Movie night",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Ice cream")).toBeTruthy();
    expect(screen.getByText("30")).toBeTruthy();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(calls.filter((u) => u === "/api/rewards/claim")).toHaveLength(1);
    expect(isValidIdempotencyKey((requestInits.find((init) => init.method === "POST" && String(init.body).includes("r1"))?.headers as Record<string, string>)["Idempotency-Key"])).toBe(true);
  });

  it("uses localized celebration copy", async () => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: claimedReward("r1", 30) },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Noche de cine", cost: 50, status: "available" }],
    }, "es");
    await userEvent.click(screen.getByRole("button", { name: "Reclamar" }));
    expect(await screen.findByText("🎉 ¡Reclamada!")).toBeTruthy();
    expect(screen.getByText("¡Lo lograste!")).toBeTruthy();
  });

  it("keeps the reward and balance when the claim fails", async () => {
    replies["/api/rewards/claim"] = [
      { status: 409, body: { error: "Reward is no longer available" } },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [
        { id: "r1", name: "Movie night", cost: 50, status: "available" },
      ],
    });
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(await screen.findByText("We could not confirm that reward. Try again.")).toBeTruthy();
    expect(screen.queryByText("Reward is no longer available")).toBeNull();
    expect(screen.getByText("80")).toBeTruthy();
    expect(screen.getByText("Movie night")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps a reward visible when a successful claim has an invalid envelope", async () => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: { reward: { id: "r1" }, xp: 30 } },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(await screen.findByText("The connection dropped before we could confirm.")).toBeTruthy();
    expect(screen.getByText("Movie night")).toBeTruthy();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["missing claimant", { claimed_by: undefined }],
    ["null claimant", { claimed_by: null }],
    ["wrong claimant", { claimed_by: "another-kid" }],
    ["wrong household", { family_id: "another-family" }],
  ] as const)("keeps a reward visible when the claim response has a %s", async (_label, identity) => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: claimedReward("r1", 30, identity) },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(await screen.findByText("The connection dropped before we could confirm.")).toBeTruthy();
    expect(screen.getByText("Movie night")).toBeTruthy();
    expect(screen.queryByText("You got it!")).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each(["en", "es"] as const)("clears the reward recovery notice after a confirmed %s retry", async (locale) => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: { reward: { id: "r1" }, xp: 30 } },
      { status: 200, body: claimedReward("r1", 30) },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 80, level: 1 },
      rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
    }, locale);
    const claim = locale === "es" ? "Reclamar" : "Claim";
    const recovery = locale === "es"
      ? "La conexión se interrumpió antes de confirmar."
      : "The connection dropped before we could confirm.";
    await userEvent.click(screen.getByRole("button", { name: claim }));
    expect(await screen.findByText(recovery)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: claim }));
    expect(await screen.findByText(locale === "es" ? "¡Lo lograste!" : "You got it!")).toBeTruthy();
    expect(screen.queryByText(recovery)).toBeNull();
    const keys = requestInits.filter((_init, i) => calls[i] === "/api/rewards/claim")
      .map((init) => (init.headers as Record<string, string>)["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it("offers an affordable reward before one the XP cannot cover", async () => {
    replies["/api/rewards/claim"] = [
      { status: 200, body: claimedReward("r2", 10) },
    ];
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 30, level: 1 },
      rewards: [
        { id: "r1", name: "Movie night", cost: 50, status: "available" },
        { id: "r2", name: "Sticker", cost: 20, status: "available" },
      ],
    });
    expect(screen.getByText("Movie night")).toBeTruthy();
    expect(screen.getByText("Sticker")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    expect(await screen.findByText("You got it!")).toBeTruthy();
    // Still celebrating the claimed one even though 10 XP no longer covers it.
    expect(screen.getByText("Sticker")).toBeTruthy();
    expect(calls.filter((u) => u === "/api/rewards/claim")).toHaveLength(1);
  });

  it('shows "Need N more XP", disabled, when no available reward is affordable', async () => {
    renderHome([], {
      user: { name: "Casey", role: "child", xp: 10, level: 1 },
      rewards: [
        { id: "r1", name: "Movie night", cost: 50, status: "available" },
      ],
    });
    expect(screen.getByText("Movie night")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    const button = screen.getByRole("button", {
      name: "Need 40 more points",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.className).toMatch(/min-h-\[44px\]/);
    await userEvent.click(button);
    expect(calls).not.toContain("/api/rewards/claim");
  });

  it('uses singular Spanish point units across a chore and the reward shelf', () => {
    renderHome(
      [{ id: "small-chore", title: "Put away one book", due_date: day(0), points: 1 }],
      {
        user: { name: "Casey", role: "child", xp: 49, level: 1 },
        rewards: [{ id: "r1", name: "Sticker", cost: 1, status: "available" }],
      },
      "es",
    );
    expect(screen.getAllByText("1 punto").length).toBeGreaterThanOrEqual(2);
  });

  it('localizes one missing point in the child reward action without leaving a token', () => {
    renderHome(
      [],
      {
        user: { name: "Casey", role: "child", xp: 49, level: 1 },
        rewards: [{ id: "r1", name: "Movie night", cost: 50, status: "available" }],
      },
      "es",
    );
    const button = screen.getByRole("button", { name: "Necesitas 1 punto más" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.queryByText("{unit}")).toBeNull();
  });
});
