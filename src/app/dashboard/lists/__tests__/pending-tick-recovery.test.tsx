/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import * as React from "react";
import {
  act,
  render as renderWithProvider,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { I18nProvider, useTranslation } from "@/i18n";
import PendingTickRecovery from "../PendingTickRecovery";
import { getPersonQueue } from "@/lib/person-queue-browser";

let changeLocale: (locale: "en" | "es") => void;
function LocaleControl() {
  const { setLocale } = useTranslation();
  React.useEffect(() => {
    changeLocale = setLocale;
  });
  return null;
}
function render(ui: React.ReactNode) {
  return renderWithProvider(ui, {
    wrapper: ({ children }) => (
      <I18nProvider locale="en">
        <LocaleControl />
        {children}
      </I18nProvider>
    ),
  });
}

jest.mock("@/lib/person-queue-browser", () => ({ getPersonQueue: jest.fn() }));
const getQueue = jest.mocked(getPersonQueue);
let ops: any[], listener: (event: any) => void;
let queue: any;
const op = (id: string, checked: boolean, state = "conflict") => ({
  id,
  action: "list-item.set-checked",
  payload: { itemId: `private-${id}`, checked },
  state,
  createdAt: 1767628800000,
});
beforeEach(() => {
  ops = [
    op("key-one", true),
    op("key-two", false, "syncing"),
    { ...op("device-key", true), action: "device.list-item.set-checked" },
  ];
  const subscribers = new Set<(event: any) => void>();
  listener = event => subscribers.forEach(fn => fn(event));
  queue = {
    ready: Promise.resolve(),
    requiresCompatibleClient: () => false,
    hasStorageReadError: () => false,
    retryStorageRead: jest.fn().mockResolvedValue(undefined),
    list: () => ops,
    subscribe: jest.fn((fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    }),
    retry: jest.fn().mockResolvedValue(undefined),
    discard: jest.fn(async (id) => {
      ops = ops.filter((o) => o.id !== id);
      listener({ type: "change" });
    }),
  };
  getQueue.mockReset();
  getQueue.mockReturnValue(queue);
});
async function open() {
  fireEvent.click(await screen.findByRole("button", { name: "Review waiting ticks" }));
  await screen.findByText("Change 1: Tick an item");
}
it("loads only the signed-in queue, hides IDs and device operations", async () => {
  render(<PendingTickRecovery userId="viewer" />);
  await open();
  expect(getQueue).toHaveBeenCalledTimes(1);
  expect(getQueue).toHaveBeenCalledWith("viewer");
  expect(screen.getAllByTestId("pending-tick-recovery-row")).toHaveLength(2);
  expect(screen.getByRole("dialog").textContent).not.toMatch(
    /private-|key-one|device-key/,
  );
  expect(
    screen.getByRole("button", { name: "Discard change 2" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(screen.queryByRole("button", { name: "Retry change 2" })).toBeNull();
});
it("keeps the same key when retrying and waits for confirmation before discarding only the chosen tick", async () => {
  render(<PendingTickRecovery userId="viewer" />);
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Retry change 1" }));
  await waitFor(() => expect(queue.retry).toHaveBeenCalledWith("key-one"));
  fireEvent.click(screen.getByRole("button", { name: "Discard change 1" }));
  expect(queue.discard).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep pending tick" }));
  expect(queue.discard).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Discard change 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Discard pending tick" }));
  await waitFor(() => expect(queue.discard).toHaveBeenCalledWith("key-one"));
  expect(ops.some((o) => o.id === "key-two")).toBe(true);
  expect(screen.getAllByTestId("pending-tick-recovery-row")).toHaveLength(1);
});

it("keeps the focused discard control through syncing and blocks activation until pending again", async () => {
  render(<PendingTickRecovery userId="viewer" />);
  await open();

  const discard = screen.getByRole("button", { name: "Discard change 1" });
  discard.focus();
  expect(discard).toHaveFocus();

  ops = ops.map((candidate) =>
    candidate.id === "key-one" ? { ...candidate, state: "syncing" } : candidate,
  );
  act(() => listener({ type: "change" }));

  const syncingDiscard = screen.getByRole("button", {
    name: "Discard change 1",
  });
  expect(syncingDiscard).toHaveAttribute("aria-disabled", "true");
  expect(syncingDiscard).toHaveFocus();
  fireEvent.keyDown(syncingDiscard, { key: "Enter", code: "Enter" });
  fireEvent.click(syncingDiscard);
  expect(queue.discard).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();

  ops = ops.map((candidate) =>
    candidate.id === "key-one" ? { ...candidate, state: "pending" } : candidate,
  );
  act(() => listener({ type: "change" }));

  const availableDiscard = screen.getByRole("button", {
    name: "Discard change 1",
  });
  expect(availableDiscard).not.toHaveAttribute("aria-disabled", "true");
  expect(availableDiscard).toHaveFocus();
  fireEvent.click(availableDiscard);
  expect(screen.getByRole("alertdialog")).toBeVisible();
});
it("clears stale confirmation on terminal auth loss", async () => {
  render(<PendingTickRecovery userId="viewer" />);
  await open();
  fireEvent.click(screen.getByRole("button", { name: "Discard change 1" }));
  ops = [];
  const { act } = await import("@testing-library/react");
  act(() => listener({ type: "auth-lost" }));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.getByText("No saved ticks are waiting.")).toBeTruthy();
  expect(screen.getByText(/Your session ended/)).toBeTruthy();
});
it("labels a queue that empties while open and allows closing; the card is gone on the next visit", async () => {
  ops = [op("key-one", true, "pending")];
  const { unmount } = render(<PendingTickRecovery userId="viewer" />);
  await open();
  ops = [];
  act(() => listener({ type: "change" }));
  await screen.findByText("No saved ticks are waiting.");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  // Kept for this visit so focus can return to its button.
  expect(
    screen.getByRole("button", { name: "Review waiting ticks" }),
  ).toBeInTheDocument();
  unmount();
  render(<PendingTickRecovery userId="viewer" />);
  await act(async () => {
    await queue.ready;
  });
  expect(
    screen.queryByRole("button", { name: "Review waiting ticks" }),
  ).toBeNull();
});

it("shows no card when nothing is waiting (a new family), only once a tick is queued", async () => {
  ops = [{ ...op("device-key", true), action: "device.list-item.set-checked" }];
  const { container } = render(
    <PendingTickRecovery userId="viewer" className="mx-4" />,
  );
  await act(async () => {
    await queue.ready;
  });
  expect(screen.queryByText("Waiting list changes")).toBeNull();
  expect(container.querySelector("section")).toBeNull();
  ops = [...ops, op("key-one", true, "pending")];
  act(() => listener({ type: "change" }));
  const heading = await screen.findByText("Waiting list changes");
  // On the host page's gutter, not edge to edge.
  expect(heading.closest("section")).toHaveClass("card-apple", "mx-4");
});

it("translates a live retry notice and open discard confirmation without subscribing again or changing the selected tick", async () => {
  render(<PendingTickRecovery userId="viewer" />);
  await open();
  const before = JSON.parse(JSON.stringify(ops));
  fireEvent.click(screen.getByRole("button", { name: "Retry change 1" }));
  await screen.findByText(
    "Retry requested. The change remains here until the server confirms it.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Discard change 1" }));
  const subscriptionsBeforeLocale = queue.subscribe.mock.calls.length;
  expect(subscriptionsBeforeLocale).toBeGreaterThan(0);
  act(() => changeLocale("es"));
  expect(
    screen.getByRole("alertdialog", {
      name: "¿Descartar esta marca pendiente?",
    }),
  ).toBeVisible();
  expect(
    screen.getByText(
      "Reintento solicitado. El cambio permanece aquí hasta que el servidor lo confirme.",
    ),
  ).toBeVisible();
  expect(screen.getByText("Cambio 1: Marcar un artículo")).toBeVisible();
  expect(queue.subscribe).toHaveBeenCalledTimes(subscriptionsBeforeLocale);
  expect(getQueue).toHaveBeenCalledTimes(1);
  expect(ops).toEqual(before);
  fireEvent.click(
    screen.getByRole("button", { name: "Descartar marca pendiente" }),
  );
  await waitFor(() => expect(queue.discard).toHaveBeenCalledWith("key-one"));
  expect(
    screen.getByText(
      "Se descartó la marca pendiente. Esto no deshace un cambio ya guardado.",
    ),
  ).toBeVisible();
  expect(ops).toEqual(before.filter((op: any) => op.id !== "key-one"));
});

it("shows retained-work recovery instead of claiming there are no pending changes", async () => {
  ops = [];
  queue.requiresCompatibleClient = () => true;
  render(<PendingTickRecovery userId="viewer" />);
  fireEvent.click(await screen.findByRole("button", { name: "Review waiting ticks" }));
  await screen.findByText(/Pending changes need a compatible app version/);
  expect(
    screen.queryByText("No saved ticks are waiting."),
  ).not.toBeInTheDocument();
  expect(queue.retry).not.toHaveBeenCalled();
  expect(queue.discard).not.toHaveBeenCalled();
});


it("offers safe storage recovery rather than an empty-state claim for unread ticks", async () => {
  ops = [];
  let blocked = true;
  queue.hasStorageReadError = () => blocked;
  queue.retryStorageRead.mockImplementation(async () => {
    blocked = false;
    ops = [op("original-key", true)];
    listener({ type: "change" });
  });
  render(<PendingTickRecovery userId="viewer" />);
  fireEvent.click(await screen.findByRole("button", { name: "Review waiting ticks" }));
  const retry = await screen.findByRole("button", { name: "Try loading saved changes" });
  expect(screen.queryByText("No saved ticks are waiting.")).not.toBeInTheDocument();
  expect(queue.retry).not.toHaveBeenCalled();
  expect(queue.discard).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await screen.findByText("Change 1: Tick an item");
  expect(ops[0].id).toBe("original-key");
  expect(screen.queryByTestId("queue-storage-recovery")).not.toBeInTheDocument();
});
