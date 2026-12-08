/**
 * @jest-environment jsdom
 */
// Board tiles act directly (#274): tap a chore to mark it done, tap a grocery
// item to tick it off, Undo in the toast, rollback when the server refuses,
// tile headings open their section, and on a paired tablet "Who's this?" first.
import "@testing-library/jest-dom";
import * as React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import TodayBoard from "../TodayBoard";
import { ToastProvider } from "@/components/ui/toast";
import type { BoardActions } from "../board-actions";
import type { TodayBoardData } from "@/app/dashboard/today/today-board-data";
import { useDeviceBoardActions } from "@/components/device/use-device-board-actions";
import type { DeviceClient } from "@/lib/device-client";
import { QueueError } from "@/lib/offline-queue";
import { I18nProvider, useTranslation } from "@/i18n";

const refresh = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const setChoreDone = jest.fn();
jest.mock("@/lib/chore-tick-client", () => ({
  setChoreDone: (...args: unknown[]) => setChoreDone(...args),
}));

type Listener = (event: { type: string }) => void;
function fakeQueue() {
  const listeners = new Set<Listener>();
  let ops: any[] = [];
  let seq = 0;
  return {
    ready: Promise.resolve(),
    enqueue: jest.fn(async (action: string, payload: any) => {
      const op = { id: `op-${++seq}`, action, payload, state: "pending" };
      ops.push(op);
      return { ...op, durable: true };
    }),
    list: () => ops,
    discard: jest.fn(async (id: string) => {
      ops = ops.filter((o) => o.id !== id);
    }),
    subscribe: (l: Listener) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    hasStorageReadError: () => false,
    retryStorageRead: jest.fn(async () => undefined),
    fail(id: string) {
      ops.find((o) => o.id === id)!.state = "conflict";
      for (const l of Array.from(listeners)) l({ type: "change" });
    },
  };
}
let personQueue = fakeQueue();
let deviceQueue = fakeQueue();
jest.mock("@/lib/person-queue-browser", () => ({
  getPersonQueue: () => personQueue,
}));
jest.mock("@/lib/device-queue-browser", () => ({
  getDeviceQueue: () => deviceQueue,
}));

// Local noon on Monday 5 January 2026 in whatever zone the test runs in.
const NOW = new Date(2026, 0, 5, 12, 0, 0);
const TODAY = "2026-01-05";

function data(overrides: Partial<TodayBoardData> = {}): TodayBoardData {
  return {
    generatedAt: NOW.toISOString(),
    version: "v1",
    members: [
      { id: "p", name: "Avery Parent", color: "purple" },
      { id: "c", name: "Casey Child", color: "green" },
    ],
    events: [],
    chores: [
      {
        id: "c1",
        title: "Feed the cat",
        dueDay: TODAY,
        status: "pending",
        assigneeId: "c",
      },
      {
        id: "c2",
        title: "Water plants",
        dueDay: TODAY,
        status: "pending",
        assigneeId: "p",
      },
    ],
    dinners: [],
    shopping: {
      items: [
        {
          id: "i1",
          content: "Milk",
          quantity: 2,
          listId: "l1",
          listName: "Groceries",
        },
        {
          id: "i2",
          content: "Bread",
          quantity: 1,
          listId: "l1",
          listName: "Groceries",
        },
      ],
      total: 3,
    },
    links: {
      calendar: "/dashboard/calendar",
      chores: "/dashboard/chores",
      meals: "/dashboard/meals",
      lists: "/dashboard/lists",
      features: "/dashboard/features",
    },
    weather: null,
    display: { idleMinutes: 0, night: null },
    ...overrides,
  };
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function renderBoard(
  props: Partial<React.ComponentProps<typeof TodayBoard>> = {},
) {
  const utils = render(
    <I18nProvider locale="en">
      <ToastProvider>
        <TodayBoard
          data={data()}
          fridgeMode={false}
          checkVersion={async () => "v1"}
          {...props}
        />
      </ToastProvider>
    </I18nProvider>,
  );
  await settle();
  return utils;
}

const chores = () => screen.getByTestId("region-chores");
const groceries = () => screen.getByTestId("region-groceries");

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  refresh.mockReset();
  setChoreDone.mockReset();
  personQueue = fakeQueue();
  deviceQueue = fakeQueue();
});
afterEach(() => {
  jest.useRealTimers();
});

describe('tile sections keep clear destinations (no "Open …" buttons)', () => {
  it("keeps section links and the Today/Chores headings readable", async () => {
    await renderBoard();
    expect(
      screen.queryByRole("link", {
        name: /^Open (calendar|meals|chores|lists)$/,
      }),
    ).toBeNull();
    expect(
      within(chores()).getByRole("link", {
        name: /Chores today\s*, open chores/,
      }),
    ).toHaveAttribute("href", "/dashboard/chores");
    expect(
      within(groceries()).getByRole("link", {
        name: /Groceries\s*, open grocery lists/,
      }),
    ).toHaveAttribute("href", "/dashboard/lists/groceries");
    expect(
      within(groceries()).getByRole("link", { name: "All shared lists" }),
    ).toHaveAttribute("href", "/dashboard/lists");
    expect(
      within(screen.getByTestId("region-today")).getByRole("heading", {
        name: /Today\s*, open calendar/,
      }),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId("region-today")).getByRole("link", {
        name: /Today\s*, open calendar/,
      }),
    ).toHaveAttribute("href", "/dashboard/calendar");
    expect(
      within(groceries()).getByRole("link", { name: "1 more to buy" }),
    ).toHaveAttribute("href", "/dashboard/lists/groceries");
  });

  it("a paired tablet (links null) gets plain headings", async () => {
    await renderBoard({
      data: data({
        links: {
          calendar: null,
          chores: null,
          meals: null,
          lists: null,
          features: null,
        },
      }),
    });
    expect(
      within(screen.getByTestId("board-grid")).queryAllByRole("link"),
    ).toHaveLength(0);
    expect(within(groceries()).getByText("1 more to buy")).toBeTruthy();
  });
});

describe("person board (#274)", () => {
  it("renders each personal-summary chore once while keeping other household work", async () => {
    await renderBoard({
      viewer: { id: "c", role: "child" },
      choresShownElsewhere: ["c1"],
    });
    expect(within(chores()).queryByText("Feed the cat")).toBeNull();
    expect(within(chores()).getByText("Water plants")).toBeTruthy();
  });

  it("keeps additional rows for the same member when the bounded summary did not load them", async () => {
    await renderBoard({
      viewer: { id: "c", role: "child" },
      choresShownElsewhere: ["c1"],
      data: data({
        chores: [
          {
            id: "c1",
            title: "Feed the cat",
            dueDay: TODAY,
            status: "pending",
            assigneeId: "c",
          },
          {
            id: "extra",
            title: "Pack school bag",
            dueDay: TODAY,
            status: "pending",
            assigneeId: "c",
          },
        ],
      }),
    });
    expect(within(chores()).queryByText("Feed the cat")).toBeNull();
    expect(
      within(chores()).getByRole("button", {
        name: /Mark done: Pack school bag/,
      }),
    ).toBeTruthy();
  });

  it("omits an empty household tile when all its work is already in the personal summary", async () => {
    await renderBoard({
      viewer: { id: "c", role: "child" },
      choresShownElsewhere: ["c1", "c2"],
    });
    expect(screen.queryByTestId("region-chores")).toBeNull();
    expect(screen.queryByText("No chores due today.")).toBeNull();
    const layout = screen.getByTestId("board-grid");
    expect(layout).toHaveAttribute("data-personal-layout");
    expect(
      layout.querySelector('[data-today-section="coming"]'),
    ).toBeInTheDocument();
    expect(layout.querySelector('[data-today-section="chores"]')).toBeNull();
  });

  it("keeps the complete fridge board even when personal-summary IDs are supplied", async () => {
    await renderBoard({
      fridgeMode: true,
      viewer: { id: "c", role: "child" },
      choresShownElsewhere: ["c1", "c2"],
    });
    expect(within(chores()).getByText("Feed the cat")).toBeTruthy();
    expect(within(chores()).getByText("Water plants")).toBeTruthy();
  });

  it("explains retained-work recovery when a grocery tick needs a compatible client", async () => {
    personQueue.enqueue.mockRejectedValue(
      new QueueError("COMPATIBLE_CLIENT_REQUIRED"),
    );
    await renderBoard({ viewer: { id: "p", role: "parent" }, fridgeMode: true });
    fireEvent.click(
      within(groceries()).getByRole("button", { name: /Tick off Milk/ }),
    );
    await settle();
    expect(
      screen.getByText(/Pending changes need a compatible app version/),
    ).toBeInTheDocument();
    expect(within(groceries()).getByText("Milk")).toBeInTheDocument();
    expect(personQueue.list()).toEqual([]);
  });
  it("keeps a grocery tick visible when queue storage cannot be read", async () => {
    personQueue.enqueue.mockRejectedValue(
      new QueueError("STORAGE_UNAVAILABLE"),
    );
    await renderBoard({ viewer: { id: "p", role: "parent" }, fridgeMode: true });
    fireEvent.click(
      within(groceries()).getByRole("button", { name: /Tick off Milk/ }),
    );
    await settle();
    expect(within(groceries()).getByText("Milk")).toBeInTheDocument();
    expect(
      screen.getByText(/couldn’t load saved changes/i),
    ).toBeInTheDocument();
    expect(personQueue.list()).toEqual([]);
  });
  it("offers deliberate storage recovery on a personal Today board", async () => {
    personQueue.hasStorageReadError = () => true;
    personQueue.retryStorageRead.mockImplementation(async () => {
      personQueue.hasStorageReadError = () => false;
    });
    await renderBoard({ viewer: { id: "p", role: "parent" } });
    const recovery = screen.getByTestId("queue-storage-recovery");
    expect(recovery).toHaveTextContent(/couldn’t load saved changes/i);
    fireEvent.click(
      within(recovery).getByRole("button", {
        name: "Try loading saved changes",
      }),
    );
    await settle();
    expect(personQueue.retryStorageRead).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("queue-storage-recovery")).toBeNull();
  });
  it("a child can tick only their own chore; a parent any chore", async () => {
    const { unmount } = await renderBoard({
      viewer: { id: "c", role: "child" },
    });
    expect(
      within(chores()).getByRole("button", {
        name: "Mark done: Feed the cat Casey",
      }),
    ).toBeTruthy();
    expect(
      within(chores()).queryByRole("button", { name: /Water plants/ }),
    ).toBeNull();
    expect(within(chores()).getByText("Water plants")).toBeTruthy();
    unmount();
    await renderBoard({ viewer: { id: "p", role: "parent" } });
    expect(
      within(chores()).getAllByRole("button", { name: /^Mark done: / }),
    ).toHaveLength(2);
  });

  it("keeps profile-only chores read-only on the signed-in board", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    await renderBoard({
      viewer: { id: "p", role: "parent" },
      data: data({
        memberProtocol: 2,
        members: [profile],
        chores: [
          {
            id: "profile-chore",
            title: "Put away blocks",
            dueDay: TODAY,
            status: "pending",
            subject: profile.subject,
          },
        ],
      }),
    });
    expect(within(chores()).getByText("Put away blocks")).toBeInTheDocument();
    expect(
      within(chores()).queryByRole("button", {
        name: /Mark done: Put away blocks/,
      }),
    ).toBeNull();
    expect(setChoreDone).not.toHaveBeenCalled();
  });

  it("keeps paused recurring profile chores visible without a completion control", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    await renderBoard({
      viewer: { id: "p", role: "parent" },
      data: data({
        memberProtocol: 2,
        members: [profile],
        chores: [
          {
            id: "profile-weekly",
            title: "Brush teeth",
            dueDay: TODAY,
            status: "pending",
            subject: profile.subject,
            actionAvailability: {
              state: "paused" as const,
              reason: "RECURRENCE_CAPABILITY_UNAVAILABLE" as const,
              recovery: "refresh-and-retain-pending" as const,
              requiresCompatibleClient: true as const,
              actions: {
                complete: false as const,
                undo: false as const,
                verify: false as const,
                reject: false as const,
              },
            },
          },
        ],
      }),
    });
    expect(within(chores()).getByText("Brush teeth")).toBeInTheDocument();
    expect(
      within(chores()).getByText(/paused while compatibility is refreshed/),
    ).toBeInTheDocument();
    expect(
      within(chores()).queryByRole("button", {
        name: /Mark done: Brush teeth/,
      }),
    ).toBeNull();
    expect(setChoreDone).not.toHaveBeenCalled();
  });

  it("without a viewer the board stays read-only", async () => {
    await renderBoard();
    expect(within(chores()).queryAllByRole("button")).toHaveLength(0);
    expect(within(groceries()).queryAllByRole("button")).toHaveLength(0);
  });

  it("tapping a chore completes it through the existing route, with Undo", async () => {
    setChoreDone.mockResolvedValue({ ok: true });
    await renderBoard({ viewer: { id: "c", role: "child" } });
    fireEvent.click(
      within(chores()).getByRole("button", {
        name: "Mark done: Feed the cat Casey",
      }),
    );
    await settle();
    expect(setChoreDone).toHaveBeenCalledWith("c1", true);
    expect(within(chores()).queryByText("Feed the cat")).toBeNull();
    expect(within(chores()).getByTestId("chore-done").textContent).toContain(
      "1 waiting for a parent's check",
    );
    const toast = screen.getByTestId("undo-toast");
    expect(toast.textContent).toContain("“Feed the cat” done");
    expect(toast.textContent).toContain("A parent will check it.");
    expect(refresh).toHaveBeenCalled();

    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await settle();
    expect(setChoreDone).toHaveBeenLastCalledWith("c1", false);
    expect(within(chores()).getByText("Feed the cat")).toBeTruthy();
  });

  it("rolls a refused completion back and says why", async () => {
    setChoreDone.mockResolvedValue({ ok: false, message: "Chore not found" });
    await renderBoard({ viewer: { id: "p", role: "parent" } });
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Mark done: Water plants/ }),
    );
    await settle();
    expect(within(chores()).getByText("Water plants")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn’t mark “Water plants” done".replace("’", "'"),
    );
    expect(screen.queryByTestId("undo-toast")).toBeNull();
  });

  // Calm Today: the personal page shows groceries as one line, so quick ticks
  // live on the list and on the person's fridge board (same person actions).
  it("tapping a grocery item queues the tick (#162 queue), hides it, and Undo queues the untick", async () => {
    await renderBoard({ viewer: { id: "c", role: "child" }, fridgeMode: true });
    expect(within(groceries()).getByText("3 to buy")).toBeTruthy();
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Milk × 2" }),
    );
    await settle();
    expect(personQueue.enqueue).toHaveBeenCalledWith("list-item.set-checked", {
      itemId: "i1",
      checked: true,
    });
    expect(within(groceries()).queryByText("Milk")).toBeNull();
    expect(within(groceries()).getByText("2 to buy")).toBeTruthy();

    const toast = screen.getByTestId("undo-toast");
    expect(toast.textContent).toContain("“Milk” ticked off");
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));
    await settle();
    expect(personQueue.enqueue).toHaveBeenLastCalledWith(
      "list-item.set-checked",
      { itemId: "i1", checked: false },
    );
    expect(within(groceries()).getByText("Milk")).toBeTruthy();
  });

  it("a queued tick the server refuses puts the item back with an error", async () => {
    await renderBoard({ viewer: { id: "c", role: "child" }, fridgeMode: true });
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Bread" }),
    );
    await settle();
    expect(within(groceries()).queryByText("Bread")).toBeNull();
    act(() => personQueue.fail("op-1"));
    await settle();
    expect(within(groceries()).getByText("Bread")).toBeTruthy();
    expect(personQueue.discard).toHaveBeenCalledWith("op-1");
    expect(screen.getByRole("alert").textContent).toContain("“Bread”");
  });

  it("the personal page keeps grocery ticks off the home line; the count opens the list", async () => {
    await renderBoard({ viewer: { id: "p", role: "parent" } });
    const line = within(groceries()).getByRole("link", {
      name: "Groceries 3 to buy , open grocery lists",
    });
    expect(line).toHaveAttribute("href", "/dashboard/lists/groceries");
    expect(line.className).toMatch(/min-h-\[52px\]/);
    expect(within(groceries()).queryByRole("button")).toBeNull();
    expect(within(groceries()).queryByText("Milk")).toBeNull();
    expect(screen.queryByTestId("grocery-item")).toBeNull();
  });

  it("tile targets are at least 48px tall (44px minimum) and keep their names", async () => {
    await renderBoard({ viewer: { id: "p", role: "parent" } });
    for (const button of within(screen.getByTestId("board-grid")).getAllByRole(
      "button",
    )) {
      expect(button.className).toMatch(/min-h-\[52px\]/);
      expect(button).toHaveAccessibleName();
    }
  });
});

describe("explicit tile actions", () => {
  it("without undo support, the toast just says what happened", async () => {
    const actions: BoardActions = {
      canCompleteChore: () => true,
      canTickGroceries: false,
      completeChore: jest.fn(async () => ({ ok: true as const })),
      setGroceryChecked: jest.fn(async () => ({ ok: true as const })),
    };
    await renderBoard({ tileActions: actions });
    expect(within(groceries()).queryAllByRole("button")).toHaveLength(0);
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Mark done: Feed the cat/ }),
    );
    await settle();
    expect(screen.queryByTestId("undo-toast")).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain(
      "“Feed the cat” done",
    );
  });
});

function fakeClient() {
  const request = jest.fn(async (_path: string, _options?: unknown) => ({}));
  return {
    client: {
      request,
      subscribe: () => () => undefined,
    } as unknown as DeviceClient,
    request,
  };
}

function DeviceBoard({
  client,
  enabled = true,
  board,
  memberProtocol = 1,
}: {
  client: DeviceClient;
  enabled?: boolean;
  board?: TodayBoardData;
  memberProtocol?: 1 | 2;
}) {
  const d =
    board ??
    data({
      links: {
        calendar: null,
        chores: null,
        meals: null,
        lists: null,
        features: null,
      },
    });
  const { actions, actor, picker } = useDeviceBoardActions({
    client,
    enabled,
    features: { chores: true, lists: true },
    members: d.members,
    memberProtocol,
    afterChange: () => undefined,
  });
  return (
    <>
      {actor && <p data-testid="device-actor">Ticking off as {actor.name}</p>}
      <TodayBoard
        data={d}
        fridgeMode
        checkVersion={async () => "v1"}
        onRefresh={() => undefined}
        tileActions={actions}
      />
      {picker}
    </>
  );
}

describe('paired tablet (#274): "Who\'s this?" and the device routes', () => {
  async function renderDevice(enabled = true) {
    const fc = fakeClient();
    render(
      <I18nProvider locale="en">
        <ToastProvider>
          <DeviceBoard client={fc.client} enabled={enabled} />
        </ToastProvider>
      </I18nProvider>,
    );
    await settle();
    return fc;
  }

  it("stays read-only while the household has tablet writes off", async () => {
    await renderDevice(false);
    expect(within(chores()).queryAllByRole("button")).toHaveLength(0);
    expect(within(groceries()).queryAllByRole("button")).toHaveLength(0);
  });

  it("completes a one-person chore for its assignee on the first tap, with “Done for Casey · Not Casey?”", async () => {
    const { request } = await renderDevice();
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Mark done: Feed the cat/ }),
    );
    await settle();
    // No "Who's this?": the chore belongs to Casey alone (owner decision 2026-11-19).
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    // Truthful attribution: the device route with the assignee as the member
    // (the server audits the device id as the actor).
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("/api/device/chores/c1/complete", {
      method: "POST",
      body: { actingMemberId: "c" },
      headers: { "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
    });
    // The assignee is not remembered as the person at the tablet.
    expect(screen.queryByTestId("device-actor")).toBeNull();
    const toast = screen.getByTestId("undo-toast");
    expect(toast.textContent).toContain("Done for Casey");
    expect(toast.textContent).toContain("“Feed the cat”. A parent will check it.");
    expect(toast.textContent).not.toContain("Child");
    expect(within(chores()).queryByText("Feed the cat")).toBeNull();

    // "Not Casey?" undoes with the tablet's own short-window route, then asks.
    fireEvent.click(within(toast).getByRole("button", { name: "Not Casey?" }));
    await settle();
    await settle();
    expect(request).toHaveBeenNthCalledWith(
      2,
      "/api/device/chores/c1/uncomplete",
      {
        method: "POST",
        body: { actingMemberId: "c" },
        headers: { "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
      },
    );
    const dialog = screen.getByTestId("who-is-this");
    fireEvent.click(within(dialog).getByRole("button", { name: "Avery" }));
    await settle();
    await settle();
    expect(request).toHaveBeenNthCalledWith(
      3,
      "/api/device/chores/c1/complete",
      expect.objectContaining({ body: { actingMemberId: "p" } }),
    );
    // A picked person gets the ordinary toast with Undo, and is remembered.
    expect(screen.getAllByTestId("undo-toast").at(-1)!.textContent).toContain(
      "“Feed the cat” done by Avery",
    );
    expect(screen.getByTestId("device-actor").textContent).toBe(
      "Ticking off as Avery Parent",
    );
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Bread" }),
    );
    await settle();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    expect(deviceQueue.enqueue).toHaveBeenCalledWith(
      "device.list-item.set-checked",
      { itemId: "i2", checked: true, actingMemberId: "p" },
    );
  });

  it("“Not Casey?” then closing the picker leaves the chore undone and open", async () => {
    const { request } = await renderDevice();
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Mark done: Feed the cat/ }),
    );
    await settle();
    fireEvent.click(
      within(screen.getByTestId("undo-toast")).getByRole("button", {
        name: "Not Casey?",
      }),
    );
    await settle();
    await settle();
    fireEvent.click(
      within(screen.getByTestId("who-is-this")).getByRole("button", {
        name: "Close",
      }),
    );
    await settle();
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(
      "/api/device/chores/c1/uncomplete",
      expect.objectContaining({ method: "POST" }),
    );
    expect(
      within(chores()).getByRole("button", { name: /Mark done: Feed the cat/ }),
    ).toBeInTheDocument();
  });

  it("asks “Who's this?” for groceries with big first-name tiles and remembers the pick for 2 minutes", async () => {
    const { request } = await renderDevice();
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Bread" }),
    );
    await settle();
    const dialog = screen.getByTestId("who-is-this");
    const tiles = within(dialog).getAllByTestId("who-is-this-member");
    // First names only on the shared screen; never a surname.
    expect(tiles.map((tile) => tile.textContent)).toEqual(["AAvery", "CCasey"]);
    expect(dialog.textContent).not.toMatch(/Parent|Child/);
    // A monogram on the member's colour, beside the name (never colour only).
    expect(tiles[0].querySelector('[data-member-color="purple"]')?.textContent).toBe("A");
    expect(tiles[0].className).toContain("min-h-[128px]");
    expect(request).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Casey" }));
    await settle();
    expect(deviceQueue.enqueue).toHaveBeenLastCalledWith(
      "device.list-item.set-checked",
      { itemId: "i2", checked: true, actingMemberId: "c" },
    );
    expect(screen.getByTestId("undo-toast").textContent).toContain(
      "“Bread” ticked off by Casey",
    );

    // Still remembered within 2 minutes of the last tap…
    act(() => {
      jest.advanceTimersByTime(60_000);
    });
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Milk × 2" }),
    );
    await settle();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    expect(deviceQueue.enqueue).toHaveBeenCalledTimes(2);

    // …and forgotten after 2 idle minutes, so the next person is asked.
    act(() => {
      jest.advanceTimersByTime(2 * 60_000 + 5_000);
    });
    expect(screen.queryByTestId("device-actor")).toBeNull();
  });

  it("keeps a grocery tick visible when tablet queue storage cannot be read", async () => {
    deviceQueue.enqueue.mockRejectedValue(
      new QueueError("STORAGE_UNAVAILABLE"),
    );
    await renderDevice();
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Bread" }),
    );
    await settle();
    fireEvent.click(
      within(screen.getByTestId("who-is-this")).getByRole("button", {
        name: "Casey",
      }),
    );
    await settle();
    expect(within(groceries()).getByText("Bread")).toBeInTheDocument();
    expect(
      screen.getByText(/couldn’t load saved changes/i),
    ).toBeInTheDocument();
    expect(deviceQueue.list()).toEqual([]);
  });

  it('closing "Who\'s this?" cancels the tap with nothing changed', async () => {
    const { request } = await renderDevice();
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Bread" }),
    );
    await settle();
    fireEvent.click(
      within(screen.getByTestId("who-is-this")).getByRole("button", {
        name: "Close",
      }),
    );
    await settle();
    expect(deviceQueue.enqueue).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(within(groceries()).getByText("Bread")).toBeTruthy();
  });

  it("a refused chore (e.g. writes turned off meanwhile) rolls back with the server message", async () => {
    const { request } = await renderDevice();
    const { DeviceApiError } = jest.requireActual("@/lib/device-client");
    request.mockRejectedValueOnce(
      new DeviceApiError(
        403,
        "DEVICE_WRITES_OFF",
        "Ticking things off on this tablet is turned off.",
      ),
    );
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Mark done: Water plants/ }),
    );
    await settle();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    expect(request).toHaveBeenCalledWith(
      "/api/device/chores/c2/complete",
      expect.objectContaining({ body: { actingMemberId: "p" } }),
    );
    expect(within(chores()).getByText("Water plants")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("turned off");
  });

  it("uses the explicit protocol-2 profile selection for a profile-only chore", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    const profileBoard = data({
      memberProtocol: 2,
      members: [profile],
      chores: [
        {
          id: "profile-chore",
          title: "Put away blocks",
          dueDay: TODAY,
          status: "pending",
          subject: profile.subject,
        },
      ],
    });
    const fc = fakeClient();
    render(
      <ToastProvider>
        <DeviceBoard
          client={fc.client}
          board={profileBoard}
          memberProtocol={2}
        />
      </ToastProvider>,
    );
    await settle();
    fireEvent.click(
      within(chores()).getByRole("button", {
        name: /Mark done: Put away blocks/,
      }),
    );
    await settle();
    // One tap: the chore's own profile, no picker (owner decision 2026-11-19).
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    expect(fc.request).toHaveBeenCalledWith(
      "/api/device/chores/profile-chore/complete",
      {
        method: "POST",
        body: { protocol: 2, selection: { memberId: "profile-casey" } },
        headers: {
          "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/),
        },
      },
    );
    const toast = screen.getByTestId("undo-toast");
    expect(toast.textContent).toContain("Done for Casey");
    // Only Casey's profile may be credited, so "Not Casey?" just undoes.
    fireEvent.click(within(toast).getByRole("button", { name: "Not Casey?" }));
    await settle();
    await settle();
    expect(fc.request).toHaveBeenLastCalledWith(
      "/api/device/chores/profile-chore/uncomplete",
      expect.objectContaining({
        body: { protocol: 2, selection: { memberId: "profile-casey" } },
      }),
    );
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    expect(fc.request).toHaveBeenCalledTimes(2);
  });

  it("keeps a grocery tap on the account picker when a profile chore is visible", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    const fc = fakeClient();
    render(
      <ToastProvider>
        <DeviceBoard
          client={fc.client}
          memberProtocol={2}
          board={data({
            memberProtocol: 2,
            members: [profile, data().members[0]],
            chores: [
              {
                id: "profile-chore",
                title: "Put away blocks",
                dueDay: TODAY,
                status: "pending",
                subject: profile.subject,
              },
            ],
          })}
        />
      </ToastProvider>,
    );
    await settle();

    // Rendering the chore capability is expected to be pure. A grocery tap
    // must still ask for an account actor, even with a visible profile chore.
    fireEvent.click(
      within(groceries()).getByRole("button", { name: "Tick off Milk × 2" }),
    );
    await settle();
    const dialog = screen.getByTestId("who-is-this");
    expect(
      within(dialog).getByRole("heading", { name: "Who's this?" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Avery" }),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole("button", { name: "Casey" }),
    ).toBeNull();
  });

  it("localizes the one-tap toast for a profile chore and the account picker", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    const fc = fakeClient();
    render(
      <I18nProvider locale="es">
        <ToastProvider>
          <DeviceBoard
            client={fc.client}
            memberProtocol={2}
            board={data({
              memberProtocol: 2,
              members: [profile],
              chores: [
                {
                  id: "profile-chore",
                  title: "Put away blocks",
                  dueDay: TODAY,
                  status: "pending",
                  subject: profile.subject,
                },
              ],
            })}
          />
        </ToastProvider>
      </I18nProvider>,
    );
    await settle();
    fireEvent.click(
      within(chores()).getByRole("button", { name: /Marcar como hecha: Put away blocks/ }),
    );
    await settle();
    expect(screen.queryByTestId("who-is-this")).toBeNull();
    const toast = screen.getByTestId("undo-toast");
    expect(toast.textContent).toContain("Hecho para Casey");
    expect(
      within(toast).getByRole("button", { name: "¿No es Casey?" }),
    ).toBeInTheDocument();
  });

  it("keeps profile-only chores read-only for a protocol-1 tablet", async () => {
    const profile = {
      id: "profile:casey",
      name: "Casey Child",
      color: "green" as const,
      subject: {
        kind: "profile" as const,
        memberId: "profile-casey",
        name: "Casey Child",
        color: "green" as const,
      },
    };
    const fc = fakeClient();
    render(
      <ToastProvider>
        <DeviceBoard
          client={fc.client}
          memberProtocol={1}
          board={data({
            members: [profile],
            chores: [
              {
                id: "profile-chore",
                title: "Put away blocks",
                dueDay: TODAY,
                status: "pending",
                subject: profile.subject,
              },
            ],
          })}
        />
      </ToastProvider>,
    );
    await settle();
    expect(within(chores()).getByText("Put away blocks")).toBeInTheDocument();
    expect(
      within(chores()).queryByRole("button", {
        name: /Mark done: Put away blocks/,
      }),
    ).toBeNull();
    expect(fc.request).not.toHaveBeenCalled();
  });
});

describe("profile protocol compatibility", () => {
  it("shows a localized recovery surface without rendering partial board rows", async () => {
    const onRefresh = jest.fn();
    await renderBoard({
      data: data({
        members: [
          {
            id: "profile:casey",
            name: "Casey",
            subject: {
              kind: "profile",
              memberId: "casey",
              name: "Casey",
              color: "green",
            },
          },
        ],
        chores: [
          {
            id: "profile-chore",
            title: "Pack bag",
            dueDay: TODAY,
            status: "pending",
            subject: {
              kind: "profile",
              memberId: "casey",
              name: "Casey",
              color: "green",
            },
          },
        ],
        protocolError: {
          code: "MEMBER_PROTOCOL_UNAVAILABLE",
          recovery: "refresh-and-retain-pending",
          requiredProtocol: 2,
          receivedProtocol: 1,
        },
      }),
      onRefresh,
    });

    expect(screen.getByTestId("today-board-compatibility")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "This family plan needs a refresh" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Pending work is kept.",
    );
    expect(screen.queryByTestId("board-grid")).toBeNull();
    expect(screen.queryByText("Pack bag")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh family plan" }),
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });
});

// Authored/unrun: translating a paired board must not replace its action
// ownership set, cancel an in-progress subject selection or replay a write.
it("keeps tablet action ownership and the picker across a locale change", async () => {
  const fc = fakeClient();
  const board = data();
  let current: BoardActions | undefined;
  function StableActionsHarness() {
    const { setLocale } = useTranslation();
    const result = useDeviceBoardActions({
      client: fc.client, enabled: true,
      features: { chores: true, lists: true }, members: board.members,
      afterChange: () => undefined,
    });
    React.useEffect(() => {
      current = result.actions;
    });
    return <>{result.picker}
      <button onClick={() => setLocale("es")}>Spanish copy</button>
      <button onClick={() => setLocale("en")}>English copy</button>
    </>;
  }
  render(<I18nProvider locale="en"><StableActionsHarness /></I18nProvider>);
  const original = current!;
  let prepared!: Promise<boolean>;
  act(() => { prepared = original.prepare!(); });
  fireEvent.click(screen.getByRole("button", { name: "Spanish copy" }));
  expect(current).toBe(original);
  expect(screen.getByRole("heading", { name: "¿Quién eres?" })).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Miembros de la familia" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Avery" }));
  await act(async () => { expect(await prepared).toBe(true); });
  expect(original.choreDoneNote!(board.chores[0])).toBe("Un padre o una madre lo revisará.");
  const failed = jest.fn();
  const stop = original.onGroceryFailed!(failed);
  try {
    await act(async () => {
      expect(await original.setGroceryChecked(board.shopping!.items[0], true)).toEqual({ ok: true });
    });
    const op = deviceQueue.list()[0];
    expect(op.payload).toMatchObject({ itemId: "i1", checked: true, actingMemberId: "p" });
    fireEvent.click(screen.getByRole("button", { name: "English copy" }));
    expect(current).toBe(original);
    expect(original.choreDoneNote!(board.chores[0])).toBe("A parent will check it.");
    await act(async () => { deviceQueue.fail(op.id); });
    expect(failed).toHaveBeenCalledWith("i1", true);
    expect(deviceQueue.enqueue).toHaveBeenCalledTimes(1);
    expect(fc.request).not.toHaveBeenCalled();
  } finally { stop(); }
});

// Every tablet tap reloads the board, which brings a new `members` array.
// Who a chore was credited to must survive that, so the "Done for" toast and
// Undo still match the person the completion was sent for.
it("remembers who a chore was credited to across a board refresh", async () => {
  const fc = fakeClient();
  const board = data();
  let current: BoardActions | undefined;
  let rerenderWith: (members: TodayBoardData["members"]) => void = () => undefined;
  function RefreshHarness() {
    const [members, setMembers] = React.useState(board.members);
    React.useEffect(() => {
      rerenderWith = setMembers;
    });
    const result = useDeviceBoardActions({
      client: fc.client, enabled: true,
      features: { chores: true, lists: true }, members,
      afterChange: () => undefined,
    });
    React.useEffect(() => {
      current = result.actions;
    });
    return <>{result.picker}</>;
  }
  render(<I18nProvider locale="en"><RefreshHarness /></I18nProvider>);
  const chore = board.chores[0]; // assigned to Casey
  const before = current!;
  await act(async () => {
    expect(await before.completeChore(chore)).toEqual({ ok: true });
  });
  expect(before.choreAttribution!(chore)?.title).toContain("Casey");

  // The board refresh: same people, new array.
  act(() => rerenderWith(board.members.map((m) => ({ ...m }))));
  const after = current!;
  expect(after).not.toBe(before);
  expect(after.choreAttribution!(chore)?.title).toContain("Casey");

  await act(async () => {
    expect(await after.undoChore!(chore)).toEqual({ ok: true });
  });
  expect(fc.request).toHaveBeenLastCalledWith(
    "/api/device/chores/c1/uncomplete",
    expect.objectContaining({ body: { actingMemberId: "c" } }),
  );
  // Undo clears the credit, so the toast does not come back.
  expect(after.choreAttribution!(chore)).toBeNull();
});
