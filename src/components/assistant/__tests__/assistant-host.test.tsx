/** @jest-environment jsdom */
import "@testing-library/jest-dom";
import * as React from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider, useTranslation } from "@/i18n";
import AssistantHost from "../AssistantHost";
import { openReportForm } from "@/lib/report-launcher";
let mockMode = "",
  mockPathname = "/dashboard/today",
  mockRecognition: any;
const mockRefresh = jest.fn();
// The smart Add box has its own tests (smart-add-box.test.tsx); here it would
// add an availability request to the exact request lists these tests assert.
jest.mock("@/components/assistant/SmartAddBox", () => ({
  SmartAddBox: () => null,
}));
jest.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
  useSearchParams: () => new URLSearchParams(mockMode),
  useRouter: () => ({ push: jest.fn(), refresh: mockRefresh }),
}));
// Existing households keep the Assistant feature (legacyDefault); simple
// mode turns it off (mockAssistantOn = false).
let mockAssistantOn = true;
jest.mock("@/components/providers/features-provider", () => ({
  useFeatures: () => ({
    features: {
      ...require("@/lib/features").defaultFeatures(),
      assistant: mockAssistantOn,
    },
  }),
}));
const response = (
  data: unknown,
  ok = true,
  headers: Record<string, string> = {},
  status = ok ? 200 : 503,
) => ({
  ok,
  status,
  headers: new Headers(headers),
  json: async () => data,
});
/**
 * A fresh, maximum-length (60 s) Today lease. Read the wall clock once: two
 * separate Date.now() reads can straddle a millisecond tick (more often under
 * CI load), giving a 60_001 ms lease that the panel correctly rejects as
 * longer than ASSISTANT_TODAY_MAX_TTL_MS.
 */
function freshTodayHeaders(): Record<string, string> {
  const generatedAt = Date.now();
  return {
    "X-Assistant-Today-Protocol": "herewoven.assistant-today.v1",
    "X-Assistant-Today-Generated-At": new Date(generatedAt).toISOString(),
    "X-Assistant-Today-Expires-At": new Date(
      generatedAt + 60_000,
    ).toISOString(),
  };
}
beforeEach(() => {
  mockAssistantOn = true;
  mockMode = "";
  mockPathname = "/dashboard/today";
  mockRefresh.mockClear();
  Object.defineProperty(global.crypto, "randomUUID", {
    value: () => "24db1d70-1278-4e01-b4aa-a0efc1f7387d",
    configurable: true,
  });
  delete (window as any).SpeechRecognition;
});

/** Report / Suggest is opened from Help or the user menu (no floating pill). */
async function openReport() {
  await act(async () => {
    openReportForm();
  });
}
async function openChat(
  user: ReturnType<typeof userEvent.setup>,
  locale: "en" | "es" = "en",
) {
  await user.click(
    screen.getByRole("button", {
      name: locale === "es" ? "Añadir o preguntar" : "Add or ask",
    }),
  );
  await user.click(
    await screen.findByRole("button", {
      name: locale === "es" ? /Preguntar al asistente/ : /Ask the assistant/,
    }),
  );
}
it("keeps a late Spanish launcher hydration-safe and localizes after hydration", async () => {
  const serverUi = (
    <I18nProvider locale="en">
      <React.Suspense fallback={null}>
        <AssistantHost role="parent" />
      </React.Suspense>
    </I18nProvider>
  );
  const clientUi = (
    <I18nProvider locale="es">
      <React.Suspense fallback={null}>
        <AssistantHost role="parent" />
      </React.Suspense>
    </I18nProvider>
  );
  const html = renderToString(serverUi);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const errors: string[] = [];
  const recoverable: unknown[] = [];
  const errorSpy = jest
    .spyOn(console, "error")
    .mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    await act(async () => {
      root = hydrateRoot(container, clientUi, {
        onRecoverableError: (error) => recoverable.push(error),
      });
    });
    expect(errors).toEqual([]);
    expect(recoverable).toEqual([]);
    // No floating Report / Suggest pill; it lives in Help and the user menu.
    expect(container.textContent).not.toContain("Informar / Sugerir");
    expect(container.textContent).toContain("Añadir o preguntar");
  } finally {
    errorSpy.mockRestore();
    act(() => root?.unmount());
    container.remove();
  }
});
it("proposes an editable list and only writes after explicit confirm", async () => {
  const user = userEvent.setup(),
    calls: any[] = [];
  global.fetch = jest.fn(async (path, options) => {
    calls.push({ path, options });
    return response(
      path === "/api/assistant"
        ? {
            reply: "Review this list.",
            action: { kind: "list_create", title: "Trip", type: "custom" },
          }
        : { list: { id: "l" } },
    );
  }) as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Make a trip list");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const title = await screen.findByLabelText("Proposed title");
  expect(calls).toHaveLength(1);
  await user.clear(title);
  await user.type(title, "Weekend trip");
  await user.click(screen.getByRole("button", { name: "Confirm and save" }));
  await screen.findByText("Saved “Weekend trip”.");
  expect(calls[1].path).toBe("/api/lists/create");
  expect(JSON.parse(calls[1].options.body).name).toBe("Weekend trip");
});
it("requires choosing an actual record and deletion checkbox", async () => {
  const user = userEvent.setup(),
    calls: string[] = [];
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    return response(
      path === "/api/assistant"
        ? {
            reply: "Choose the exact list.",
            action: { kind: "list_delete", title: "Trip" },
          }
        : {
            lists: [
              { id: "l", name: "Trip", type: "custom", description: "Camping" },
              {
                id: "other",
                name: "Trip",
                type: "custom",
                description: "Beach",
              },
            ],
          },
    );
  }) as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Remove Trip");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByLabelText("Item to remove");
  expect(
    screen.getByRole("option", { name: "Trip · custom · Camping" }),
  ).toHaveValue("l");
  expect(
    screen.getByRole("option", { name: "Trip · custom · Beach" }),
  ).toHaveValue("other");
  expect(
    screen.getByRole("button", { name: "Remove selected item" }),
  ).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Item to remove"), "l");
  expect(
    screen.getByRole("button", { name: "Remove selected item" }),
  ).toBeDisabled();
  await user.click(screen.getByRole("checkbox"));
  expect(
    screen.getByRole("button", { name: "Remove selected item" }),
  ).toBeEnabled();
  expect(calls).toEqual(["/api/assistant", "/api/lists"]);
});

it("keeps a chore proposal and draft when member choices fail, then reloads choices only", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  let memberLoads = 0;
  let releaseMembers: (() => void) | undefined;
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Choose who does it.",
        action: {
          kind: "chore_create",
          title: "Recycling",
          frequency: "weekly",
          weekdays: [1, 4],
          points: 10,
          difficulty: "easy",
        },
      });
    if (path === "/api/family/members") {
      memberLoads += 1;
      if (memberLoads === 1)
        return response({ error: "Provider unavailable" }, false);
      if (memberLoads === 2)
        return new Promise((resolve) => {
          releaseMembers = () =>
            resolve(
              response({
                members: [{ id: "member-a", name: "Avery" }],
              }),
            );
        });
      return response({ members: [{ id: "member-a", name: "Avery" }] });
    }
    return response({ chore: { id: "chore-a" } });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  const draft = "Add recycling Mondays and Thursdays";
  await user.type(within(dialog).getByLabelText("Your message"), draft);
  await user.click(within(dialog).getByRole("button", { name: "Send" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Could not load choices.",
  );
  expect(within(dialog).getByLabelText("Proposed title")).toHaveValue(
    "Recycling",
  );
  expect(within(dialog).getByLabelText("Your message")).toHaveValue(draft);
  const reload = within(dialog).getByRole("button", { name: "Reload choices" });
  const retrying = user.click(reload);
  await waitFor(() => expect(releaseMembers).toEqual(expect.any(Function)));
  await user.click(reload);
  releaseMembers!();
  await retrying;
  await within(dialog).findByRole("option", { name: "Avery" });
  expect(calls).toEqual([
    "/api/assistant",
    "/api/family/members",
    "/api/family/members",
  ]);

  await user.selectOptions(
    within(dialog).getByLabelText("Chore assignee"),
    "member-a",
  );
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm and save" }),
  );
  await within(dialog).findByText("Saved “Recycling”.");
  expect(calls).toEqual([
    "/api/assistant",
    "/api/family/members",
    "/api/family/members",
    "/api/chores/create",
  ]);
});

it("keeps a removal proposal when its choices GET fails, then reloads that GET only", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  let eventLoads = 0;
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Choose the exact event.",
        action: { kind: "event_delete", title: "Dentist" },
      });
    if (path === "/api/events") {
      eventLoads += 1;
      if (eventLoads === 1) throw new TypeError("Offline");
      return response({
        events: [
          {
            id: "event-a",
            title: "Dentist",
            start_time: "2026-10-12T15:00:00Z",
          },
        ],
      });
    }
    return response({ success: true });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Your message"),
    "Remove dentist",
  );
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Could not load choices.",
  );
  expect(within(dialog).getByLabelText("Item to remove")).toBeInTheDocument();
  await user.click(
    within(dialog).getByRole("button", { name: "Reload choices" }),
  );
  await within(dialog).findByRole("option", { name: /Dentist/ });
  expect(calls).toEqual(["/api/assistant", "/api/events", "/api/events"]);

  await user.selectOptions(
    within(dialog).getByLabelText("Item to remove"),
    "event-a",
  );
  await user.click(within(dialog).getByRole("checkbox"));
  await user.click(
    within(dialog).getByRole("button", { name: "Remove selected item" }),
  );
  await within(dialog).findByText("Removed “Dentist”.");
  expect(calls).toEqual([
    "/api/assistant",
    "/api/events",
    "/api/events",
    "/api/events",
  ]);
});
it("simple mode: with the Assistant feature off, Add or ask keeps quick add but hides Ask and photo import", async () => {
  mockAssistantOn = false;
  const user = userEvent.setup();
  render(<AssistantHost role="parent" />);
  await user.click(screen.getByRole("button", { name: "Add or ask" }));
  expect(await screen.findByRole("link", { name: /Add event/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Ask the assistant/ })).toBeNull();
  expect(screen.queryByRole("link", { name: /Add from a photo/ })).toBeNull();
  // The assistant-open event cannot open the chat either.
  await act(async () => {
    window.dispatchEvent(new Event("herewoven:assistant-open"));
  });
  expect(document.querySelector("[data-person-assistant-panel]")).toBeNull();
});
it("child gets reports (from Help or the menu) but no paid assistant and no floating pill; shared fridge opens neither", async () => {
  const view = render(<AssistantHost role="child" />);
  expect(screen.queryByRole("button", { name: "Add or ask" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Report / Suggest" })).toBeNull();
  expect(document.querySelector("[data-person-assistant]")).toBeNull();
  await openReport();
  expect(await screen.findByLabelText("Title")).toBeTruthy();
  view.unmount();
  mockMode = "mode=fridge";
  render(<AssistantHost role="parent" />);
  expect(screen.queryByRole("button", { name: "Report / Suggest" })).toBeNull();
  await openReport();
  expect(screen.queryByLabelText("Title")).toBeNull();
});
it("tucks launchers away for external form focus and restores dialog focus", async () => {
  const user = userEvent.setup();
  render(
    <>
      <label htmlFor="settings-field">Settings field</label>
      <input id="settings-field" />
      <button type="button">Other control</button>
      <AssistantHost role="parent" />
    </>,
  );
  const launchers = document.querySelector<HTMLElement>(
    "[data-person-assistant]",
  )!;
  const settingsField = screen.getByLabelText("Settings field");
  const other = screen.getByRole("button", { name: "Other control" });
  const assistantLauncher = screen.getByRole("button", {
    name: "Add or ask",
  });

  await user.click(settingsField);
  expect(launchers).toHaveAttribute("data-launchers-suppressed", "true");
  expect(launchers).toHaveClass(
    "invisible",
    "pointer-events-none",
    "opacity-0",
  );
  expect(assistantLauncher).toHaveAttribute("tabindex", "-1");

  await user.click(other);
  expect(launchers).not.toHaveAttribute("data-launchers-suppressed");
  expect(launchers).not.toHaveClass("invisible");
  expect(assistantLauncher).not.toHaveAttribute("tabindex");

  await openChat(user);
  expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Add or ask" })).toHaveFocus(),
  );
});
it("keeps both launcher actions reachable in a compact 320px layout", () => {
  render(<AssistantHost role="parent" />);
  const launchers = document.querySelector<HTMLElement>(
    "[data-person-assistant]",
  )!;
  expect(launchers).toHaveClass(
    "relative",
    "w-full",
    "max-[320px]:w-full",
    "max-[320px]:flex-nowrap",
    "max-[320px]:justify-end",
    "pb-4",
    "md:pb-6",
  );
  const buttons = within(launchers).getAllByRole("button");
  // Only Add or ask: Report / Suggest moved to Help and the user menu.
  expect(buttons).toHaveLength(1);
  expect(screen.getByRole("button", { name: "Add or ask" })).toBeVisible();
  for (const button of buttons) {
    expect(button).toHaveClass(
      "min-h-[44px]",
      "max-[320px]:h-11",
      "max-[320px]:w-11",
      "max-[320px]:shrink-0",
    );
  }
  expect(screen.queryByText("Report / Suggest")).toBeNull();
  expect(screen.getByText("Add or ask")).toHaveClass("max-[320px]:sr-only");
});
it("keeps a chat draft when the assistant is closed and reopened", async () => {
  const user = userEvent.setup();
  render(<AssistantHost role="parent" />);
  await openChat(user);
  const message = screen.getByLabelText("Your message");
  await user.type(message, "Add library pickup tomorrow");
  await user.click(screen.getByRole("button", { name: "Close" }));
  await openChat(user);
  expect(screen.getByLabelText("Your message")).toHaveValue(
    "Add library pickup tomorrow",
  );
});
it("simple mode: Report / Suggest stays but the Assistant chat tab is hidden while the feature is off", async () => {
  mockAssistantOn = false;
  render(<AssistantHost role="parent" />);
  await openReport();
  expect(await screen.findByLabelText("Title", { exact: true })).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Report / Suggest", pressed: true }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Assistant" })).toBeNull();
});
it("keeps exact report labels and unsent values after reopening", async () => {
  const user = userEvent.setup();
  render(<AssistantHost role="parent" />);
  await openReport();
  await user.type(
    screen.getByLabelText("Title", { exact: true }),
    "Fixture report draft",
  );
  await user.type(
    screen.getByLabelText("What happened or what would help?", { exact: true }),
    "Fixture details remain private and unsent.",
  );
  await user.click(screen.getByRole("button", { name: "Close" }));
  await openReport();
  expect(screen.getByLabelText("Title", { exact: true })).toHaveValue(
    "Fixture report draft",
  );
  expect(
    screen.getByLabelText("What happened or what would help?", { exact: true }),
  ).toHaveValue("Fixture details remain private and unsent.");
});
it("saves private feedback and displays a real receipt", async () => {
  const user = userEvent.setup();
  global.fetch = jest.fn(async () =>
    response({ report: { id: "saved-receipt" } }),
  ) as any;
  render(<AssistantHost role="parent" />);
  await openReport();
  await user.type(screen.getByLabelText("Title"), "More calendar controls");
  await user.type(
    screen.getByLabelText("What happened or what would help?"),
    "Please let me change calendar density.",
  );
  await user.click(screen.getByRole("button", { name: "Save report" }));
  expect(await screen.findByRole("status")).toHaveTextContent("saved-receipt");
});
it("voice fills draft, never sends automatically, and stops when closing", async () => {
  class Recognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: any;
    onerror: any;
    onend: any;
    start = jest.fn();
    abort = jest.fn();
    constructor() {
      mockRecognition = this;
    }
  }
  (window as any).SpeechRecognition = Recognition;
  const user = userEvent.setup();
  global.fetch = jest.fn() as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.click(screen.getByRole("button", { name: "Voice input" }));
  const { act } = require("@testing-library/react");
  act(() =>
    mockRecognition.onresult({ results: [[{ transcript: "Add milk" }]] }),
  );
  expect(screen.getByLabelText("Your message")).toHaveValue("Add milk");
  expect(global.fetch).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(mockRecognition.abort).toHaveBeenCalled();
});
it("preserves text typed while voice was listening without submitting either draft", async () => {
  class Recognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: any;
    onerror: any;
    onend: any;
    start = jest.fn();
    abort = jest.fn();
    constructor() {
      mockRecognition = this;
    }
  }
  (window as any).SpeechRecognition = Recognition;
  const user = userEvent.setup();
  global.fetch = jest.fn() as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.click(screen.getByRole("button", { name: "Voice input" }));
  await user.type(screen.getByLabelText("Your message"), "Keep my typed plan");
  const { act } = require("@testing-library/react");
  act(() =>
    mockRecognition.onresult({
      results: [[{ transcript: "Older voice plan" }]],
    }),
  );
  expect(screen.getByLabelText("Your message")).toHaveValue(
    "Keep my typed plan",
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your draft changed while listening",
  );
  expect(global.fetch).not.toHaveBeenCalled();
});

it("unconfigured AI is shown honestly and keyboard closes the sheet", async () => {
  const user = userEvent.setup();
  global.fetch = jest.fn(async () =>
    response({ error: "AI is not connected yet." }, false),
  ) as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Add milk");
  await user.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("not connected");
  expect(
    screen.getByRole("link", { name: "Household AI setup in Settings" }),
  ).toHaveAttribute("href", "/dashboard/settings?setup=ai#ai-capture");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("keeps a failed chat request exact while retrying without overwriting a newer draft", async () => {
  const user = userEvent.setup();
  const calls: { path: string; body?: any }[] = [];
  let attempt = 0;
  global.fetch = jest.fn(async (path, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : undefined;
    calls.push({ path: String(path), body });
    if (attempt++ === 0) throw new TypeError("Failed to fetch");
    return response({ reply: "Recovered answer.", action: null });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const message = screen.getByLabelText("Your message");
  await user.type(message, "Add school pickup tomorrow");
  await user.click(screen.getByRole("button", { name: "Send" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("No connection");
  expect(message).toHaveValue("Add school pickup tomorrow");
  await user.clear(message);
  await user.type(message, "A newer draft");
  await user.click(screen.getByRole("button", { name: "Retry message" }));

  await screen.findByText("Recovered answer.");
  expect(message).toHaveValue("A newer draft");
  expect(calls).toHaveLength(2);
  expect(calls[0].path).toBe("/api/assistant");
  expect(calls[1].path).toBe("/api/assistant");
  expect(calls[1].body).toEqual(calls[0].body);

  await user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(calls[2].path).toBe("/api/assistant");
  expect(calls[2].body.messages.at(-1)).toEqual({
    role: "user",
    content: "A newer draft",
  });
});

it("localizes provider setup and unreadable chat recovery without granting teen setup access", async () => {
  const user = userEvent.setup();
  let mode: "setup" | "unreadable" = "setup";
  global.fetch = jest.fn(async () =>
    mode === "setup"
      ? response(
          {
            error:
              "AI is not connected yet. Ask a parent to connect the household AI provider.",
          },
          false,
        )
      : response({ reply: "missing action" }),
  ) as any;

  render(
    <I18nProvider locale="es">
      <AssistantHost role="teen" />
    </I18nProvider>,
  );
  await openChat(user, "es");
  const dialog = screen.getByRole("dialog");
  const message = within(dialog).getByLabelText("Tu mensaje");
  await user.type(message, "Ayuda");
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "La IA del hogar aún no está conectada",
  );
  expect(
    within(dialog).queryByRole("link", {
      name: "Configurar la IA del hogar en Ajustes",
    }),
  ).toBeNull();
  expect(message).toHaveValue("Ayuda");

  mode = "unreadable";
  await user.click(
    within(dialog).getByRole("button", { name: "Reintentar mensaje" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "No se pudo leer la respuesta de IA",
  );
  expect(
    within(dialog).getByRole("button", { name: "Reintentar mensaje" }),
  ).toBeEnabled();
});

it("locks chat send and retry controls while a recovery request is pending", async () => {
  const user = userEvent.setup();
  let attempt = 0;
  let release!: (value: unknown) => void;
  global.fetch = jest.fn(async () => {
    if (attempt++ === 0) throw new TypeError("Failed to fetch");
    return new Promise((resolve) => {
      release = resolve;
    });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const message = screen.getByLabelText("Your message");
  await user.type(message, "Check the calendar");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("button", { name: "Retry message" });
  await user.click(screen.getByRole("button", { name: "Retry message" }));

  expect(screen.getByRole("button", { name: "Retry message" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Working…" })).toBeDisabled();
  release(response({ reply: "Done.", action: null }));
  await screen.findByText("Done.");
});

it.each([
  [429, "Chat limit reached. Your question is still here; try again later."],
  [
    413,
    "That message is too long. Your question is still here; shorten it and try again.",
  ],
])(
  "keeps the draft and avoids actions for chat status %s",
  async (status, copy) => {
    const user = userEvent.setup();
    const calls: string[] = [];
    global.fetch = jest.fn(async (path) => {
      calls.push(String(path));
      return response({ error: "server detail" }, false, {}, status);
    }) as any;

    render(<AssistantHost role="parent" />);
    await openChat(user);
    const message = screen.getByLabelText("Your message");
    const draft = status === 429 ? "Try again" : "A message that is too long";
    await user.type(message, draft);
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(copy);
    expect(message).toHaveValue(draft);
    expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Review proposed action" }),
    ).toBeNull();
    expect(calls).toEqual(["/api/assistant"]);
  },
);

it("offers a read-only affected-section check after an uncertain action without a mutation retry", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      });
    throw new TypeError("Connection lost after the write");
  }) as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Make a trip list");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await user.click(
    await screen.findByRole("button", { name: "Confirm and save" }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "connection ended before confirmation",
  );
  const checkLink = screen.getByRole("link", { name: "Check Lists" });
  expect(checkLink).toHaveAttribute("href", "/dashboard/lists");
  expect(screen.queryByRole("button", { name: "Retry message" })).toBeNull();
  expect(calls).toEqual(["/api/assistant", "/api/lists/create"]);
});

it("preserves uncertain-action recovery across report tabs until explicitly cleared", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      });
    if (path === "/api/feedback")
      return response({ error: "Reports unavailable" }, false);
    throw new TypeError("Connection lost after the write");
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Your message"),
    "Make a trip list",
  );
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  await user.click(
    await within(dialog).findByRole("button", { name: "Confirm and save" }),
  );
  await within(dialog).findByRole("link", { name: "Check Lists" });

  await user.click(within(dialog).getByRole("button", { name: "My reports" }));
  await waitFor(() =>
    expect(calls).toEqual([
      "/api/assistant",
      "/api/lists/create",
      "/api/feedback",
    ]),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Could not load your reports. Try again.",
  );
  expect(within(dialog).queryByText("No saved reports to show.")).toBeNull();
  await user.click(
    within(dialog).getByRole("button", { name: "Report / Suggest" }),
  );
  expect(
    within(dialog).getByRole("heading", {
      name: "Report a bug or suggest a feature",
    }),
  ).toBeInTheDocument();
  await user.click(within(dialog).getByRole("button", { name: "Assistant" }));

  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "connection ended before confirmation",
  );
  expect(
    within(dialog).getByRole("link", { name: "Check Lists" }),
  ).toHaveAttribute("href", "/dashboard/lists");
  expect(
    within(dialog).queryByRole("region", { name: "Review proposed action" }),
  ).toBeNull();
  expect(
    within(dialog).queryByRole("button", { name: "Confirm and save" }),
  ).toBeNull();
  expect(calls).toEqual([
    "/api/assistant",
    "/api/lists/create",
    "/api/feedback",
  ]);

  await user.click(within(dialog).getByRole("button", { name: "Clear chat" }));
  expect(within(dialog).queryByRole("alert")).toBeNull();
  expect(
    within(dialog).queryByRole("link", { name: "Check Lists" }),
  ).toBeNull();
});

it("keeps Chat recovery ahead of a Reports request that resolves after the write", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  let reportLoads = 0;
  let releaseReports!: (value: unknown) => void;
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      });
    if (path === "/api/feedback") {
      reportLoads += 1;
      if (reportLoads === 1)
        return new Promise((resolve) => {
          releaseReports = resolve;
        });
      return response({ error: "Reports unavailable" }, false);
    }
    throw new TypeError("Connection lost after the write");
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Your message"),
    "Make a trip list",
  );
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  await within(dialog).findByRole("button", { name: "Confirm and save" });

  await user.click(within(dialog).getByRole("button", { name: "My reports" }));
  await waitFor(() => expect(reportLoads).toBe(1));
  await user.click(within(dialog).getByRole("button", { name: "Assistant" }));
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm and save" }),
  );
  await within(dialog).findByRole("link", { name: "Check Lists" });

  releaseReports(response({ error: "Reports unavailable" }, false));
  await waitFor(() =>
    expect(within(dialog).getByRole("alert")).toHaveTextContent(
      "connection ended before confirmation",
    ),
  );

  await user.click(within(dialog).getByRole("button", { name: "My reports" }));
  await within(dialog).findByRole("alert");
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "Could not load your reports. Try again.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Assistant" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "connection ended before confirmation",
  );
  expect(
    within(dialog).getByRole("link", { name: "Check Lists" }),
  ).toBeInTheDocument();
  expect(
    within(dialog).queryByRole("button", { name: "Confirm and save" }),
  ).toBeNull();
  expect(
    within(dialog).queryByRole("button", { name: "Retry message" }),
  ).toBeNull();
  expect(calls).toEqual([
    "/api/assistant",
    "/api/feedback",
    "/api/lists/create",
    "/api/feedback",
  ]);
});

it("does not resurrect a late Reports failure after Chat recovery is cleared", async () => {
  const user = userEvent.setup();
  let releaseReports!: (value: unknown) => void;
  global.fetch = jest.fn(async (path) => {
    if (path === "/api/feedback")
      return new Promise((resolve) => {
        releaseReports = resolve;
      });
    throw new TypeError("Unexpected request");
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "My reports" }));
  await user.click(within(dialog).getByRole("button", { name: "Assistant" }));
  await user.click(within(dialog).getByRole("button", { name: "Clear chat" }));

  releaseReports(response({ error: "Reports unavailable" }, false));
  await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
  expect(within(dialog).queryByText("No saved reports to show.")).toBeNull();
});

it("does not let a late Reports failure overwrite Report state", async () => {
  const user = userEvent.setup();
  let releaseReports!: (value: unknown) => void;
  global.fetch = jest.fn(async (path, options) => {
    // The reports loader sends an explicit GET; keep that pending while the
    // report form performs its independent POST.
    if (
      path === "/api/feedback" &&
      (!options?.method || options.method === "GET")
    )
      return new Promise((resolve) => {
        releaseReports = resolve;
      });
    if (path === "/api/feedback") return response({ report: { id: "r-1" } });
    throw new TypeError("Unexpected request");
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "My reports" }));
  await waitFor(() => expect(releaseReports).toEqual(expect.any(Function)));
  await user.click(
    within(dialog).getByRole("button", { name: "Report / Suggest" }),
  );
  await user.type(within(dialog).getByLabelText("Title"), "Calendar bug");
  await user.type(
    within(dialog).getByLabelText("What happened or what would help?"),
    "The calendar view needs a clearer loading state.",
  );
  await user.click(within(dialog).getByRole("button", { name: "Save report" }));
  await within(dialog).findByText(/Report saved privately/);

  releaseReports(response({ error: "Reports unavailable" }, false));
  await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
  expect(
    within(dialog).getByText(/Report saved privately/),
  ).toBeInTheDocument();
});

it("keeps a grocery proposal editable after list discovery fails until explicit confirm", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  let listLoads = 0;
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review this grocery item.",
        action: { kind: "grocery_add", title: "Milk" },
      });
    if (path === "/api/lists") {
      listLoads += 1;
      return listLoads === 1
        ? response({ error: "Lists unavailable" }, false)
        : response({ lists: [{ id: "grocery-a", type: "grocery" }] });
    }
    return response({ item: { id: "item-a" } });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Add milk");
  await user.click(screen.getByRole("button", { name: "Send" }));
  const confirm = await screen.findByRole("button", {
    name: "Confirm and save",
  });
  await user.click(confirm);

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Could not load choices.",
  );
  expect(
    screen.getByRole("region", { name: "Review proposed action" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Confirm and save" }),
  ).toBeEnabled();
  expect(calls).toEqual(["/api/assistant", "/api/lists"]);

  await user.click(screen.getByRole("button", { name: "Confirm and save" }));
  await screen.findByText("Saved “Milk”.");
  expect(calls).toEqual([
    "/api/assistant",
    "/api/lists",
    "/api/lists",
    "/api/lists/items/create",
  ]);
});

it("keeps a grocery item write uncertain after discovery succeeds", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review this grocery item.",
        action: { kind: "grocery_add", title: "Milk" },
      });
    if (path === "/api/lists")
      return response({ lists: [{ id: "grocery-a", type: "grocery" }] });
    throw new TypeError("Connection lost after the write");
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Add milk");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await user.click(
    await screen.findByRole("button", { name: "Confirm and save" }),
  );

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "connection ended before confirmation",
  );
  expect(screen.getByRole("link", { name: "Check Groceries" })).toHaveAttribute(
    "href",
    "/dashboard/lists/groceries",
  );
  expect(screen.queryByRole("button", { name: "Confirm and save" })).toBeNull();
  expect(calls).toEqual([
    "/api/assistant",
    "/api/lists",
    "/api/lists/items/create",
  ]);
});

it("requires choosing a real household member before creating a weekly chore", async () => {
  const user = userEvent.setup(),
    calls: any[] = [];
  global.fetch = jest.fn(async (path, options) => {
    calls.push({ path, options });
    return response(
      path === "/api/assistant"
        ? {
            reply: "Choose who does it.",
            action: {
              kind: "chore_create",
              title: "Recycling",
              frequency: "weekly",
              weekdays: [1, 4],
              points: 10,
              difficulty: "easy",
            },
          }
        : path === "/api/family/members"
          ? { members: [{ id: "member-a", name: "Avery" }] }
          : { chore: { id: "c" } },
    );
  }) as any;
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(
    screen.getByLabelText("Your message"),
    "Add recycling Mondays and Thursdays",
  );
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByLabelText("Chore assignee");
  expect(
    screen.getByRole("button", { name: "Confirm and save" }),
  ).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Chore assignee"), "member-a");
  expect(
    screen.getByRole("button", { name: "Confirm and save" }),
  ).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Confirm and save" }));
  await screen.findByText("Saved “Recycling”.");
  expect(calls[2].path).toBe("/api/chores/create");
  expect(JSON.parse(calls[2].options.body).assigned_to).toBe("member-a");
});

it("localizes the shell, report and voice copy while retaining an unsent draft", async () => {
  const user = userEvent.setup();
  function LocaleSwitcher() {
    const { setLocale } = useTranslation();
    return (
      <button type="button" onClick={() => setLocale("es")}>
        Cambiar idioma
      </button>
    );
  }
  render(
    <I18nProvider locale="en">
      <LocaleSwitcher />
      <AssistantHost role="parent" />
    </I18nProvider>,
  );
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  const message = within(dialog).getByLabelText("Your message");
  await user.type(message, "Keep this unsent");
  await user.click(screen.getByRole("button", { name: "Cambiar idioma" }));

  expect(
    within(dialog).getByRole("heading", { name: "Asistente de IA" }),
  ).toBeInTheDocument();
  expect(within(dialog).getByLabelText("Tu mensaje")).toHaveValue(
    "Keep this unsent",
  );
  expect(
    within(dialog).getByRole("button", { name: "Entrada de voz" }),
  ).toBeDisabled();
  expect(dialog).toHaveTextContent(
    "La voz no está disponible en este navegador; puedes escribir.",
  );

  await user.click(
    within(dialog).getByRole("button", { name: "Informar / Sugerir" }),
  );
  expect(
    within(dialog).getByRole("heading", {
      name: "Informar de un error o sugerir una función",
    }),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByLabelText("¿Qué ocurrió o qué ayudaría?"),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole("button", { name: "Guardar informe" }),
  ).toBeInTheDocument();
});

it("localizes the proposed-action review without translating generated titles", async () => {
  const user = userEvent.setup();
  global.fetch = jest.fn(async (path) =>
    response(
      path === "/api/assistant"
        ? {
            reply: "Review this list.",
            action: {
              kind: "list_create",
              title: "Weekend trip",
              type: "custom",
            },
          }
        : { list: { id: "l" } },
    ),
  ) as any;
  render(
    <I18nProvider locale="es">
      <AssistantHost role="parent" />
    </I18nProvider>,
  );
  await openChat(user, "es");
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Tu mensaje"),
    "Crea una lista",
  );
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  const review = await within(dialog).findByRole("region", {
    name: "Revisar acción propuesta",
  });
  expect(within(review).getByLabelText("Título propuesto")).toHaveValue(
    "Weekend trip",
  );
  expect(
    within(review).getByRole("button", { name: "Confirmar y guardar" }),
  ).toBeInTheDocument();
  expect(
    within(review).getByRole("button", { name: "Cancelar propuesta" }),
  ).toBeInTheDocument();
});

it("localizes semantic voice errors without changing recognition behavior", async () => {
  class Recognition {
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: any;
    onerror: any;
    onend: any;
    start = jest.fn();
    abort = jest.fn();
    constructor() {
      mockRecognition = this;
    }
  }
  (window as any).SpeechRecognition = Recognition;
  const user = userEvent.setup();
  render(
    <I18nProvider locale="es">
      <AssistantHost role="parent" />
    </I18nProvider>,
  );
  await openChat(user, "es");
  await user.click(screen.getByRole("button", { name: "Entrada de voz" }));
  const { act } = require("@testing-library/react");
  act(() => mockRecognition.onerror({ error: "not-allowed" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Se denegó el acceso al micrófono. Aún puedes escribir.",
  );
});

it("localizes weekly action review controls and weekday choices", async () => {
  const user = userEvent.setup();
  global.fetch = jest.fn(async (path) =>
    response(
      path === "/api/assistant"
        ? {
            reply: "Choose the weekly days.",
            action: {
              kind: "chore_create",
              title: "Recycling",
              frequency: "weekly",
              weekdays: [1, 4],
              points: 10,
              difficulty: "easy",
            },
          }
        : { members: [{ id: "member-a", name: "Avery" }] },
    ),
  ) as any;
  render(
    <I18nProvider locale="es">
      <AssistantHost role="parent" />
    </I18nProvider>,
  );
  await openChat(user, "es");
  const dialog = screen.getByRole("dialog");
  await user.type(
    within(dialog).getByLabelText("Tu mensaje"),
    "Añade reciclaje",
  );
  await user.click(within(dialog).getByRole("button", { name: "Enviar" }));
  expect(await within(dialog).findByText("Repetir los")).toBeInTheDocument();
  expect(
    within(dialog).getByText("Elige uno o más días de cada semana."),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole("checkbox", { name: "Lunes" }),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByRole("checkbox", { name: "Jueves" }),
  ).toBeInTheDocument();
});

it("re-localizes a static action failure after switching language", async () => {
  const user = userEvent.setup();
  function LocaleSwitcher() {
    const { setLocale } = useTranslation();
    return (
      <button type="button" onClick={() => setLocale("es")}>
        Cambiar idioma
      </button>
    );
  }
  global.fetch = jest.fn(async () =>
    response({
      reply: "Review the event time.",
      action: {
        kind: "event_create",
        title: "Pickup",
        start: "2026-10-10T15:00",
        end: "2026-10-10T14:00",
      },
    }),
  ) as any;
  render(
    <I18nProvider locale="en">
      <LocaleSwitcher />
      <AssistantHost role="parent" />
    </I18nProvider>,
  );
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Your message"), "Add pickup");
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  await user.click(
    within(dialog).getByRole("button", { name: "Confirm and save" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Choose a valid start and later end time.",
  );
  await user.click(screen.getByRole("button", { name: "Cambiar idioma" }));
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "Elige un inicio válido y una hora de finalización posterior.",
  );
});

it("keeps an invalid event proposal editable without POST, then writes only after correction", async () => {
  const user = userEvent.setup();
  const calls: string[] = [];
  global.fetch = jest.fn(async (path) => {
    calls.push(String(path));
    if (path === "/api/assistant")
      return response({
        reply: "Review the event time.",
        action: {
          kind: "event_create",
          title: "Pickup",
          start: "2026-10-10T15:00",
          end: "2026-10-10T14:00",
        },
      });
    return response({ event: { id: "event-a" } });
  }) as any;

  render(<AssistantHost role="parent" />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.type(within(dialog).getByLabelText("Your message"), "Add pickup");
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  const proposal = await within(dialog).findByRole("region", {
    name: "Review proposed action",
  });
  await user.click(
    within(proposal).getByRole("button", { name: "Confirm and save" }),
  );
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Choose a valid start and later end time.",
  );
  expect(
    within(dialog).getByRole("region", { name: "Review proposed action" }),
  ).toBeInTheDocument();
  expect(calls).toEqual(["/api/assistant"]);

  const end = within(proposal).getByLabelText("Proposed end");
  fireEvent.change(end, { target: { value: "2026-10-10T15:30" } });
  await user.click(
    within(proposal).getByRole("button", { name: "Confirm and save" }),
  );
  await within(dialog).findByText("Saved “Pickup”.");
  expect(calls).toEqual(["/api/assistant", "/api/events"]);
});

it("sends an explicit Include Today choice and keeps the draft on an unavailable response", async () => {
  const user = userEvent.setup();
  const calls: any[] = [];
  global.fetch = jest.fn(async (path, options) => {
    calls.push({ path, options });
    return response(
      {
        error: "Today context is unavailable.",
        code: "ASSISTANT_TODAY_UNAVAILABLE",
      },
      false,
    );
  }) as any;
  render(<AssistantHost role="parent" todayContextEnabled />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  const draft = "What is on today?";
  await user.type(within(dialog).getByLabelText("Your message"), draft);
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  expect(calls).toHaveLength(1);
  expect(JSON.parse(calls[0].options.body).includeToday).toBe(true);
  expect(within(dialog).getByLabelText("Your message")).toHaveValue(draft);
  expect(within(dialog).getByRole("alert")).toHaveTextContent(
    "Today context is unavailable right now.",
  );
});

it("discloses the Today provider payload in both locales and tracks the opt-in state", async () => {
  const user = userEvent.setup();
  function LocaleSwitcher() {
    const { setLocale } = useTranslation();
    return (
      <button type="button" onClick={() => setLocale("es")}>
        Cambiar idioma
      </button>
    );
  }

  render(
    <I18nProvider locale="en">
      <LocaleSwitcher />
      <AssistantHost role="parent" todayContextEnabled />
    </I18nProvider>,
  );
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Household records are not attached.");
  expect(dialog).toHaveTextContent(
    "When selected, this request sends a short, read-only summary of today’s events, chores, dinner, groceries and food items marked to use soon to your household’s configured AI provider.",
  );

  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  expect(dialog).not.toHaveTextContent("Household records are not attached.");
  expect(dialog).toHaveTextContent(
    "Include Today is on: this request sends a short, read-only summary of today’s events, chores, dinner, groceries and food items marked to use soon to your household’s configured AI provider.",
  );

  await user.click(screen.getByRole("button", { name: "Cambiar idioma" }));
  expect(dialog).toHaveTextContent(
    "Incluir Hoy está activado: esta solicitud envía un resumen breve y de solo lectura de los eventos, tareas, cena, compras y alimentos marcados para usar pronto al proveedor de IA configurado para tu hogar.",
  );
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Incluir Hoy/i }),
  );
  expect(dialog).toHaveTextContent("No se adjuntan registros del hogar.");
});

it("blocks an expired Today action until an explicit fresh preview", async () => {
  const user = userEvent.setup();
  let calls = 0,
    now = 1_000;
  const expiredGenerated = new Date().toISOString();
  const expired = {
    "X-Assistant-Today-Protocol": "herewoven.assistant-today.v1",
    "X-Assistant-Today-Generated-At": expiredGenerated,
    "X-Assistant-Today-Expires-At": new Date(
      Date.parse(expiredGenerated) + 60_000,
    ).toISOString(),
  };
  const fresh = freshTodayHeaders();
  global.fetch = jest.fn(async () => {
    calls += 1;
    const result = response(
      {
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      },
      true,
      calls === 1 ? expired : fresh,
    );
    if (calls === 1) {
      return {
        ...result,
        json: async () => {
          now = 1_001;
          return result.json();
        },
      };
    }
    return result;
  }) as any;
  render(<AssistantHost role="parent" todayContextEnabled />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  await user.type(
    within(dialog).getByLabelText("Your message"),
    "Plan a trip list",
  );
  const performanceSpy = jest
    .spyOn(performance, "now")
    .mockImplementation(() => now);
  try {
    fireEvent.submit(
      within(dialog).getByRole("button", { name: "Send" }).closest("form")!,
    );
    const confirm = await within(dialog).findByRole("button", {
      name: "Confirm and save",
    });
    now = 61_001;
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(
      within(dialog).getByText(/Today context has expired/i),
    ).toBeInTheDocument();
    const newerDraft = "Keep this newer draft";
    await user.type(within(dialog).getByLabelText("Your message"), newerDraft);
    await user.click(
      within(dialog).getByRole("button", { name: "Refresh Today context" }),
    );
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Confirm and save" }),
      ).toBeEnabled(),
    );
    expect(within(dialog).getByLabelText("Your message")).toHaveValue(
      newerDraft,
    );
    expect(calls).toBe(2);
  } finally {
    performanceSpy.mockRestore();
  }
});

it("fails closed for a noncanonical or overlong freshness lease", async () => {
  const user = userEvent.setup();
  const generated = new Date().toISOString();
  global.fetch = jest.fn(async () =>
    response(
      {
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      },
      true,
      {
        "X-Assistant-Today-Protocol": "wrong.protocol",
        "X-Assistant-Today-Generated-At": generated,
        "X-Assistant-Today-Expires-At": new Date(
          Date.parse(generated) + 60_001,
        ).toISOString(),
      },
    ),
  ) as any;
  render(<AssistantHost role="parent" todayContextEnabled />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  await user.type(within(dialog).getByLabelText("Your message"), "Plan a list");
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "Today context is unavailable right now.",
  );
  expect(
    within(dialog).queryByRole("region", { name: "Review proposed action" }),
  ).toBeNull();
});

it("expires a Today preview when the tab backgrounds before confirmation", async () => {
  const user = userEvent.setup();
  const generated = new Date().toISOString();
  global.fetch = jest.fn(async () =>
    response(
      {
        reply: "Review this list.",
        evidence: [
          {
            ref: `asr1_${"a".repeat(64)}`,
            kind: "event",
            label: "School trip source",
            observedAt: generated,
            href: "/dashboard/calendar/edit?id=event-a",
          },
        ],
        action: { kind: "list_create", title: "Trip", type: "custom" },
      },
      true,
      {
        "X-Assistant-Today-Protocol": "herewoven.assistant-today.v1",
        "X-Assistant-Today-Generated-At": generated,
        "X-Assistant-Today-Expires-At": new Date(
          Date.parse(generated) + 30_000,
        ).toISOString(),
      },
    ),
  ) as any;
  render(<AssistantHost role="parent" todayContextEnabled />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  await user.type(within(dialog).getByLabelText("Your message"), "Plan a list");
  await user.click(within(dialog).getByRole("button", { name: "Send" }));
  const confirm = await within(dialog).findByRole("button", {
    name: "Confirm and save",
  });
  await waitFor(() => expect(confirm).toBeEnabled());
  expect(
    within(dialog).getByRole("link", { name: "School trip source" }),
  ).toHaveAttribute("href", "/dashboard/calendar/edit?id=event-a");
  const originalVisibility = Object.getOwnPropertyDescriptor(
    document,
    "visibilityState",
  );
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "hidden",
  });
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(confirm).toBeDisabled());
  expect(
    within(dialog).queryByRole("link", { name: "School trip source" }),
  ).toBeNull();
  expect(
    within(dialog).getByText("Refresh Today to check these sources again."),
  ).toBeInTheDocument();
  expect(
    within(dialog).getByText(/Today context has expired/i),
  ).toBeInTheDocument();
  if (originalVisibility) {
    Object.defineProperty(document, "visibilityState", originalVisibility);
  } else {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  }
});

it("fails closed when the monotonic lease clock moves backwards", async () => {
  const user = userEvent.setup();
  const generated = new Date().toISOString();
  const performanceSpy = jest.spyOn(performance, "now").mockReturnValue(1_000);
  global.fetch = jest.fn(async () =>
    response(
      {
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      },
      true,
      {
        "X-Assistant-Today-Protocol": "herewoven.assistant-today.v1",
        "X-Assistant-Today-Generated-At": generated,
        "X-Assistant-Today-Expires-At": new Date(
          Date.parse(generated) + 30_000,
        ).toISOString(),
      },
    ),
  ) as any;
  try {
    render(<AssistantHost role="parent" todayContextEnabled />);
    await openChat(user);
    const dialog = screen.getByRole("dialog");
    await user.click(
      within(dialog).getByRole("checkbox", { name: /Include Today/i }),
    );
    await user.type(
      within(dialog).getByLabelText("Your message"),
      "Plan a list",
    );
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    const confirm = await within(dialog).findByRole("button", {
      name: "Confirm and save",
    });
    await waitFor(() => expect(confirm).toBeEnabled());
    performanceSpy.mockReturnValue(900);
    await user.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(
      within(dialog).getByText(/Today context has expired/i),
    ).toBeInTheDocument();
  } finally {
    performanceSpy.mockRestore();
  }
});

it("rejects a Today response that arrives after the request-start lease", async () => {
  const user = userEvent.setup();
  const generated = new Date().toISOString();
  // The clock jumps past the 60 s lease only once the request is on the
  // wire. A call-count mock (1st call 1 000, then 61 001) is not enough:
  // React 19's scheduler also reads performance.now and can take the first
  // value before the panel records the lease start.
  let requestSent = false;
  global.fetch = jest.fn(async () => {
    requestSent = true;
    return response(
      {
        reply: "Review this list.",
        action: { kind: "list_create", title: "Trip", type: "custom" },
      },
      true,
      {
        "X-Assistant-Today-Protocol": "herewoven.assistant-today.v1",
        "X-Assistant-Today-Generated-At": generated,
        "X-Assistant-Today-Expires-At": new Date(
          Date.parse(generated) + 60_000,
        ).toISOString(),
      },
    );
  }) as any;
  render(<AssistantHost role="parent" todayContextEnabled />);
  await openChat(user);
  const dialog = screen.getByRole("dialog");
  await user.click(
    within(dialog).getByRole("checkbox", { name: /Include Today/i }),
  );
  const draft = "Plan a list";
  await user.type(within(dialog).getByLabelText("Your message"), draft);
  requestSent = false;
  const performanceSpy = jest
    .spyOn(performance, "now")
    .mockImplementation(() => (requestSent ? 61_001 : 1_000));
  try {
    fireEvent.submit(
      within(dialog).getByRole("button", { name: "Send" }).closest("form")!,
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Today context is unavailable right now.",
    );
    expect(within(dialog).getByLabelText("Your message")).toHaveValue(draft);
    expect(
      within(dialog).queryByRole("region", { name: "Review proposed action" }),
    ).toBeNull();
  } finally {
    performanceSpy.mockRestore();
  }
});

it("retains a report after a malformed receipt and retries its exact original body after navigation", async () => {
  const user = userEvent.setup();
  const bodies: string[] = [];
  global.fetch = jest.fn(async (_path, options) => {
    bodies.push(String(options?.body));
    return response({
      report: bodies.length === 1 ? {} : { id: "confirmed-report" },
    });
  }) as unknown as typeof fetch;
  const view = render(<AssistantHost role="parent" />);
  await openReport();
  await user.type(screen.getByLabelText("Title"), "Private report draft");
  await user.type(
    screen.getByLabelText("What happened or what would help?"),
    "Keep this draft until a receipt is confirmed.",
  );
  await user.click(screen.getByRole("button", { name: "Save report" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Title")).toHaveValue("Private report draft");
  expect(
    screen.getByLabelText("What happened or what would help?"),
  ).toHaveValue("Keep this draft until a receipt is confirmed.");
  expect(JSON.parse(bodies[0]).page).toBe("/dashboard/today");
  mockPathname = "/dashboard/calendar";
  view.rerender(<AssistantHost role="parent" />);
  await user.click(screen.getByRole("button", { name: "Save report" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "confirmed-report",
  );
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
  expect(screen.getByLabelText("Title")).toHaveValue("");
});

// Authored/unrun: explicit source refresh cannot erase deliberate proposal edits.
it.each(["same", "different", "unavailable"] as const)(
  "keeps edited fields after a %s-kind source refresh and never writes automatically",
  async (mode) => {
    const user = userEvent.setup();
    let calls = 0,
      clock = 1000;
    const headers = freshTodayHeaders();
    const paths: string[] = [];
    global.fetch = jest.fn(async (path) => {
      paths.push(String(path));
      calls += 1;
      if (calls > 1 && mode === "unavailable")
        throw new TypeError("Synthetic unavailable refresh");
      return response(
        {
          reply: "Review the proposal.",
          sourceProof: `synthetic-proof-${calls}`,
          action:
            calls > 1 && mode === "different"
              ? { kind: "grocery_add", title: "Changed kind" }
              : {
                  kind: "list_create",
                  title: calls > 1 ? "Provider replacement" : "Trip",
                  type: "custom",
                },
        },
        true,
        headers,
      );
    }) as any;
    render(
      <AssistantHost role="parent" todayContextEnabled confirmationEnabled />,
    );
    await openChat(user);
    await user.click(screen.getByRole("checkbox", { name: /Include Today/i }));
    await user.type(
      screen.getByLabelText("Your message"),
      "Create a trip list",
    );
    const spy = jest.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      fireEvent.submit(
        screen.getByRole("button", { name: "Send" }).closest("form")!,
      );
      const title = await screen.findByLabelText("Proposed title");
      fireEvent.change(title, {
        target: { value: "Human edited camping list" },
      });
      clock = 61001;
      fireEvent(document, new Event("visibilitychange"));
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Confirm and save" }),
        ).toBeDisabled(),
      );
      await user.click(
        screen.getByRole("button", { name: "Refresh Today context" }),
      );
      await waitFor(() => expect(calls).toBe(2));
      await waitFor(() =>
        expect(screen.getByLabelText("Proposed title")).toHaveValue(
          "Human edited camping list",
        ),
      );
      const confirm = screen.getByRole("button", { name: "Confirm and save" });
      await waitFor(() =>
        mode === "same"
          ? expect(confirm).toBeEnabled()
          : expect(confirm).toBeDisabled(),
      );
      expect(paths).toEqual(["/api/assistant", "/api/assistant"]);
    } finally {
      spy.mockRestore();
    }
  },
);

// Authored/unrun: exact target details must load before deletion can be approved.
it("reviews the current removal target and sends both source and target proofs only after confirmation", async () => {
  const user = userEvent.setup();
  const calls: Array<{ path: string; body: any }> = [];
  const headers = freshTodayHeaders();
  global.fetch = jest.fn(async (path, options) => {
    calls.push({
      path: String(path),
      body: options?.body ? JSON.parse(String(options.body)) : undefined,
    });
    if (path === "/api/assistant")
      return response(
        {
          reply: "Choose the list to remove.",
          action: { kind: "list_delete", title: "Supplies" },
          sourceProof: "synthetic-source",
        },
        true,
        headers,
      );
    if (path === "/api/lists")
      return response({
        lists: [
          {
            id: "list-a",
            name: "Supplies",
            type: "custom",
            _count: { items: 1 },
          },
        ],
      });
    if (path === "/api/assistant/actions/target")
      return response({
        target: {
          id: "list-a",
          title: "Current camping supplies",
          context: "custom",
          itemCount: 2,
          proof: "synthetic-target",
        },
      });
    return response({ success: true });
  }) as any;
  render(
    <AssistantHost role="parent" todayContextEnabled confirmationEnabled />,
  );
  await openChat(user);
  await user.click(screen.getByRole("checkbox", { name: /Include Today/i }));
  await user.type(
    screen.getByLabelText("Your message"),
    "Remove the supplies list",
  );
  await user.click(screen.getByRole("button", { name: "Send" }));
  const chooser = await screen.findByLabelText("Item to remove");
  expect(
    screen.getByRole("button", { name: "Remove selected item" }),
  ).toBeDisabled();
  await user.selectOptions(chooser, "list-a");
  const consent = await screen.findByRole("checkbox", {
    name: "I confirm removing “Current camping supplies”",
  });
  expect(
    screen.getByText("This also removes 2 list items."),
  ).toBeInTheDocument();
  expect(calls.map((call) => call.path)).toEqual([
    "/api/assistant",
    "/api/lists",
    "/api/assistant/actions/target",
  ]);
  await user.click(consent);
  await user.click(
    screen.getByRole("button", { name: "Remove selected item" }),
  );
  await screen.findByText("Removed “Current camping supplies”.");
  expect(calls[3]).toEqual({
    path: "/api/assistant/actions/confirm",
    body: {
      kind: "list_delete",
      sourceProof: "synthetic-source",
      targetProof: "synthetic-target",
      body: { listId: "list-a" },
    },
  });
  expect(calls).toHaveLength(4);
});

// Authored/unrun: profile identity is a human choice, never an authenticated actor.
it.each([true, false])(
  "keeps an email-free profile explicit when recurrence support is %s",
  async (supported) => {
    const user = userEvent.setup();
    const calls: Array<{ path: string; body: any }> = [];
    global.fetch = jest.fn(async (path, options) => {
      calls.push({
        path: String(path),
        body: options?.body ? JSON.parse(String(options.body)) : undefined,
      });
      if (path === "/api/assistant")
        return response({
          reply: "Choose who does it.",
          action: {
            kind: "chore_create",
            title: "Put away shoes",
            frequency: "weekly",
            weekdays: [1, 4],
            points: 10,
            difficulty: "easy",
          },
        });
      if (path === "/api/family/members")
        return response({
          members: [{ id: "same-id", name: "Signed-in parent" }],
        });
      if (path === "/api/family/profiles")
        return response({
          profiles: [
            {
              id: "same-id",
              name: "Young child",
              role: "child",
              age: 3,
              revision: 2,
              archived_at: null,
            },
          ],
          profileChoreSupported: true,
          profileChoreRecurrenceSupported: supported,
        });
      return response({ choreId: "created-chore" });
    }) as any;
    render(<AssistantHost role="parent" profileAssignmentEnabled />);
    await openChat(user);
    await user.type(
      screen.getByLabelText("Your message"),
      "Make a shoes chore",
    );
    await user.click(screen.getByRole("button", { name: "Send" }));
    const assignee = await screen.findByLabelText("Chore assignee");
    await user.selectOptions(assignee, "profile:same-id");
    expect(
      screen.getByText(/This is an email-free family profile/),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Proposed title")).toHaveValue(
      "Put away shoes",
    );
    const confirm = screen.getByRole("button", { name: "Confirm and save" });
    if (!supported) {
      expect(confirm).toBeDisabled();
      expect(screen.getByLabelText("Chore frequency")).toHaveValue("weekly");
      expect(
        screen.getByText(/Repeating chores are paused for this profile/),
      ).toBeInTheDocument();
      expect(calls).toHaveLength(3);
      return;
    }
    await user.click(confirm);
    await screen.findByText("Saved “Put away shoes”.");
    expect(calls[3].path).toBe("/api/assistant/actions/confirm");
    expect(calls[3].body).toMatchObject({
      kind: "chore_create",
      profileRevision: 2,
      body: {
        protocol: 2,
        selection: { memberId: "same-id" },
        frequency: "weekly",
        weekly_days: [1, 4],
      },
    });
    expect(calls[3].body.body).not.toHaveProperty("assigned_to");
    expect(calls).toHaveLength(4);
  },
);

// Authored source only; no provider request or test execution at this checkpoint.
it("keeps the chat draft when an oversized reply cannot be decoded", async () => {
  const decode = jest.fn(async () => ({
    reply: "Oversized reply",
    action: null,
  }));
  global.fetch = jest.fn(async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ "content-length": "1048576" }),
    json: decode,
  })) as unknown as typeof fetch;
  const user = userEvent.setup();
  render(<AssistantHost role="parent" />);
  await openChat(user);
  await user.type(screen.getByLabelText("Your message"), "Help with dinner");
  await user.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByRole("alert");
  expect(decode).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Your message")).toHaveValue("Help with dinner");
  expect(screen.getByRole("button", { name: "Retry message" })).toBeEnabled();
  expect(screen.queryByText("Oversized reply")).toBeNull();
});

it("retains the exact feedback request after an oversized receipt and retries it explicitly", async () => {
  const bodies: string[] = [];
  const decode = jest.fn(async () => ({ report: { id: "unconfirmed" } }));
  global.fetch = jest.fn(async (_input, init) => {
    bodies.push(String(init?.body));
    return bodies.length === 1
      ? ({
          ok: true,
          status: 200,
          headers: new Headers({ "content-length": "131072" }),
          json: decode,
        } as unknown as Response)
      : response({ report: { id: "confirmed-receipt" } });
  }) as typeof fetch;
  const user = userEvent.setup();
  render(<AssistantHost role="parent" />);
  await openReport();
  await user.type(screen.getByLabelText("Title"), "Calendar feedback");
  await user.type(
    screen.getByLabelText("What happened or what would help?"),
    "Please preserve this original private report.",
  );
  await user.click(screen.getByRole("button", { name: "Save report" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Title")).toHaveValue("Calendar feedback");
  expect(decode).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Save report" }));
  expect(await screen.findByRole("status")).toHaveTextContent(
    "confirmed-receipt",
  );
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toBe(bodies[0]);
});
