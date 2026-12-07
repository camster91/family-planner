/**
 * @jest-environment jsdom
 */
// Offline "mark done" on the kid home (#162, OFFLINE_SYNC.md "chore.complete"):
// a tick while offline is saved on the device ("Saved, will sync"), syncs when
// the connection returns, and a refused replay puts the chore back and says so.
// A real offline queue (memory store) stands behind getPersonQueue.
import * as React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import KidHome from "../KidHome";
import { ToastProvider } from "@/components/ui/toast";
import { FeaturesProvider } from "@/components/providers/features-provider";
import { defaultFeatures } from "@/lib/features";
import { I18nProvider } from "@/i18n";
import {
  createOfflineQueue,
  type OfflineQueue,
  type SendRequest,
} from "@/lib/offline-queue";

const refresh = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: jest.fn() }),
}));

let queue: OfflineQueue | null = null;
let online = false;
let sent: SendRequest[] = [];
let replies: Array<{ status: number; body: unknown } | "network"> = [];
let stored: string | null = null;
let keys = 0;
let failWrites = false;

function makeQueue(): OfflineQueue {
  return createOfflineQueue({
    store: {
      read: async () => stored,
      write: async (v) => {
        if (failWrites) throw new DOMException("quota", "QuotaExceededError");
        stored = v;
      },
      remove: async () => {
        stored = null;
      },
    },
    send: async (request) => {
      sent.push(request);
      const reply = replies.shift() ?? { status: 200, body: { success: true } };
      if (reply === "network") throw new TypeError("Failed to fetch");
      return reply;
    },
    now: () => Date.now(),
    random: () => 0.5,
    newKey: () => `kid-offline-key-${String(++keys).padStart(4, "0")}`,
    isOnline: () => online,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  });
}

jest.mock("@/lib/person-queue-browser", () => ({
  getPersonQueue: () => {
    if (!queue) queue = makeQueue();
    return queue;
  },
}));

let fetchCalls: string[] = [];
function setNavigatorOnline(value: boolean) {
  online = value;
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => value,
  });
}

beforeAll(() => {
  jest.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
  jest.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});
afterAll(() => jest.restoreAllMocks());

beforeEach(() => {
  queue?.dispose();
  queue = null;
  sent = [];
  replies = [];
  stored = null;
  keys = 0;
  failWrites = false;
  fetchCalls = [];
  refresh.mockClear();
  window.localStorage.clear();
  setNavigatorOnline(false);
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    fetchCalls.push(String(input));
    throw new TypeError("Failed to fetch");
  }) as unknown as typeof fetch;
});

const pad = (n: number) => String(n).padStart(2, "0");
function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T00:00:00.000Z`;
}

const CHORES = [
  {
    id: "chore-1",
    title: "Feed the cat",
    status: "pending",
    due_date: today(),
    assigned_to: "kid-1",
    preparation_epoch: 4,
    icon: null,
    routine: null,
    routine_order: null,
  },
  {
    id: "chore-2",
    title: "Water plants",
    status: "pending",
    due_date: today(),
    assigned_to: "kid-1",
    preparation_epoch: 0,
    icon: null,
    routine: null,
    routine_order: null,
  },
];

function renderHome(locale: "en" | "es" = "en") {
  return render(
    <I18nProvider locale={locale}>
      <FeaturesProvider initial={{ ...defaultFeatures() }}>
        <ToastProvider>
          <KidHome
            user={{ id: "kid-1", family_id: "family-1", name: "Casey", role: "child" }}
            chores={CHORES}
            events={[]}
            rewards={[]}
          />
        </ToastProvider>
      </FeaturesProvider>
    </I18nProvider>,
  );
}

const row = (id: string) =>
  document.querySelector(`[data-testid="kid-mission"][data-chore-id="${id}"]`) as HTMLElement;

async function goOnline() {
  setNavigatorOnline(true);
  await act(async () => {
    await queue!.handleOnline();
  });
}

describe("KidHome offline mark done", () => {
  it("saves the tick on the device, shows 'Saved, will sync', and syncs when back online", async () => {
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));

    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBe("pending"));
    expect(row("chore-1").textContent).toContain("Saved, will sync");
    expect(
      await screen.findByText("Saved on this device. It will sync when you're back online."),
    ).toBeTruthy();
    // Offline: no direct request was attempted and nothing was sent yet.
    expect(fetchCalls).toEqual([]);
    expect(sent).toEqual([]);

    await goOnline();
    expect(sent).toEqual([
      {
        method: "POST",
        path: "/api/chores/complete",
        body: { choreId: "chore-1", expected: { assignedTo: "kid-1", completionEpoch: 4 } },
        idempotencyKey: "kid-offline-key-0001",
      },
    ]);
    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBeNull());
    // Still shown done until the refresh brings the server's state.
    expect(row("chore-1").textContent).toContain("You did it!");
    expect(row("chore-1").textContent).not.toContain("Saved, will sync");
    expect(refresh).toHaveBeenCalled();
  });

  it("a refused replay puts the chore back and says why briefly", async () => {
    replies = [
      { status: 409, body: { error: { code: "CHORE_CHANGED_SINCE_QUEUED", retryable: false } } },
    ];
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBe("pending"));

    await goOnline();
    expect(await screen.findByText("“Feed the cat” was not marked done")).toBeTruthy();
    expect(
      screen.getByText("It changed while you were offline. Check it and tap again."),
    ).toBeTruthy();
    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBeNull());
    expect(row("chore-1").textContent).not.toContain("You did it!");
    expect(screen.getByRole("button", { name: /Feed the cat/ }).hasAttribute("disabled")).toBe(false);
    // Final: the refused operation is gone, never retried.
    expect(queue!.list()).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("a deleted chore is reported as removed (Spanish)", async () => {
    replies = [{ status: 404, body: { error: "Chore not found" } }];
    renderHome("es");
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    await waitFor(() => expect(row("chore-1").textContent).toContain("Guardada, se sincronizará"));
    await goOnline();
    expect(await screen.findByText("“Feed the cat” no se marcó como hecha")).toBeTruthy();
    expect(screen.getByText("Se quitó mientras no tenías conexión.")).toBeTruthy();
  });

  it("Undo before it synced drops the saved tick without any request", async () => {
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBe("pending"));
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(queue!.list()).toEqual([]));
    await waitFor(() => expect(row("chore-1").textContent).not.toContain("You did it!"));
    await goOnline();
    expect(sent).toEqual([]);
  });

  it("does not promise 'Saved' when device storage refuses the write", async () => {
    renderHome();
    await act(async () => {
      await queue!.ready;
    });
    failWrites = true;
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    expect(await screen.findByText("Couldn't mark it done")).toBeTruthy();
    expect(screen.queryByText("Saved on this device. It will sync when you're back online.")).toBeNull();
    expect(row("chore-1").getAttribute("data-sync-state")).toBeNull();
    expect(row("chore-1").textContent).not.toContain("You did it!");
    expect(queue!.list()).toEqual([]);
  });

  it("Undo after a send was attempted undoes on the server and forgets the queued tick", async () => {
    replies = ["network"]; // the replay may have landed; its response was lost
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    await waitFor(() => expect(row("chore-1").getAttribute("data-sync-state")).toBe("pending"));
    await goOnline();
    expect(sent).toHaveLength(1);
    const [op] = queue!.list();
    expect(op.state).toBe("pending");
    expect(op.attempts).toBeGreaterThan(0);

    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      fetchCalls.push(String(input));
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }) as unknown as typeof fetch;
    await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(fetchCalls).toContain("/api/chores/uncomplete"));
    await waitFor(() => expect(queue!.list()).toEqual([]));
    await waitFor(() => expect(row("chore-1").textContent).not.toContain("You did it!"));
  });

  it("a request that drops mid-tap while 'online' is saved for later instead of failing", async () => {
    setNavigatorOnline(true);
    online = false; // the queue sees no connection yet
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Water plants/ }));
    expect(fetchCalls).toEqual(["/api/chores/complete"]);
    await waitFor(() => expect(row("chore-2").getAttribute("data-sync-state")).toBe("pending"));
    expect(screen.queryByText("Couldn't mark it done")).toBeNull();
  });

  it("restores a saved tick after a reload and keeps showing it until it syncs", async () => {
    queue = makeQueue();
    await queue.ready;
    await queue.enqueue("chore.complete", { choreId: "chore-2", assignedTo: "kid-1", completionEpoch: 0 });
    renderHome();
    await waitFor(() => expect(row("chore-2").getAttribute("data-sync-state")).toBe("pending"));
    expect(row("chore-2").textContent).toContain("Saved, will sync");
  });

  it("online, a tick goes straight to the server and nothing is queued", async () => {
    setNavigatorOnline(true);
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      fetchCalls.push(String(input));
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }) as unknown as typeof fetch;
    renderHome();
    await userEvent.click(screen.getByRole("button", { name: /Feed the cat/ }));
    await screen.findByRole("button", { name: "Undo" });
    expect(fetchCalls).toEqual(["/api/chores/complete"]);
    expect(queue!.list()).toEqual([]);
    expect(sent).toEqual([]);
    expect(row("chore-1").getAttribute("data-sync-state")).toBeNull();
  });
});
