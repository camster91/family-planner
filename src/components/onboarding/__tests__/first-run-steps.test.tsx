/**
 * @jest-environment jsdom
 */
// First run steps 3 and 4: three starting chores, then a calendar.
import * as React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FirstChoresStep } from "../FirstChoresStep";
import { FirstCalendarStep, readSyncProviders } from "../FirstCalendarStep";

type Handler = (url: string, init?: RequestInit) => { status: number; body: unknown };

function mockFetch(handler: Handler) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const { status, body } = handler(url, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return calls;
}

const MEMBERS = { members: [{ id: "parent-1", name: "Avery", role: "parent" }] };
const PROFILES = {
  profiles: [
    { id: "kid-1", name: "Casey", role: "child", age: 7, archived_at: null, revision: 1 },
    { id: "kid-2", name: "Riley", role: "child", age: 9, archived_at: null, revision: 1 },
  ],
  profileChoreSupported: true,
  profileChoreRecurrenceSupported: true,
};

afterEach(() => {
  jest.restoreAllMocks();
  window.sessionStorage.clear();
});

const STEP = { onDone: jest.fn(), onSkip: jest.fn(), storageScope: "u1" };

describe("FirstChoresStep", () => {
  it("starts with three ideas taking turns across the children and creates each once", async () => {
    let created = 0;
    const calls = mockFetch((url) => {
      if (url === "/api/family/members") return { status: 200, body: MEMBERS };
      if (url === "/api/family/profiles") return { status: 200, body: PROFILES };
      if (url === "/api/chores/create") return { status: 200, body: { chore: { id: `c${++created}` } } };
      return { status: 404, body: null };
    });
    const onDone = jest.fn();
    render(<FirstChoresStep {...STEP} onDone={onDone} />);

    const rows = await screen.findAllByTestId("first-chore-row");
    expect(rows).toHaveLength(3);
    expect(screen.getByRole("textbox", { name: "Chore 1" })).toHaveValue("Make your bed");
    expect(screen.getByRole("combobox", { name: "Who does chore 1" })).toHaveValue("p:kid-1");
    expect(screen.getByRole("combobox", { name: "Who does chore 2" })).toHaveValue("p:kid-2");
    expect(screen.getByRole("combobox", { name: "Who does chore 3" })).toHaveValue("p:kid-1");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 3 chores" }));
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    const posts = calls.filter((c) => c.url === "/api/chores/create");
    expect(posts).toHaveLength(3);
    const first = JSON.parse(String(posts[0].init?.body));
    expect(first).toMatchObject({ protocol: 2, selection: { memberId: "kid-1" }, title: "Make your bed", frequency: "daily" });
    const keys = posts.map((p) => (p.init?.headers as Record<string, string>)["Idempotency-Key"]);
    expect(new Set(keys).size).toBe(3);
  });

  it("freezes a chore whose reply was lost and retries it with the same key", async () => {
    let attempt = 0;
    const calls = mockFetch((url) => {
      if (url === "/api/family/members") return { status: 200, body: MEMBERS };
      if (url === "/api/family/profiles") return { status: 409, body: { error: "PROFILE_SETUP_UNSUPPORTED" } };
      if (url === "/api/chores/create") {
        attempt += 1;
        return attempt === 2 ? { status: 503, body: { error: "busy" } } : { status: 200, body: { chore: { id: `c${attempt}` } } };
      }
      return { status: 404, body: null };
    });
    const onDone = jest.fn();
    render(<FirstChoresStep {...STEP} onDone={onDone} />);
    await screen.findAllByTestId("first-chore-row");
    // No profiles: everything goes to the parent with a login.
    expect(screen.getByRole("combobox", { name: "Who does chore 2" })).toHaveValue("u:parent-1");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 3 chores" }));
    });
    // A 503 does not prove the chore was not made: no edits until confirmed.
    await screen.findByText(/Not confirmed yet/);
    expect(onDone).not.toHaveBeenCalled();
    const statuses = screen.getAllByTestId("first-chore-row").map((row) => row.getAttribute("data-status"));
    expect(statuses).toEqual(["added", "uncertain", "added"]);
    expect(screen.getByRole("textbox", { name: "Chore 2" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "Who does chore 2" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove chore 2" })).toBeDisabled();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 1 chore" }));
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const posts = calls.filter((c) => c.url === "/api/chores/create");
    const key = (i: number) => (posts[i].init?.headers as Record<string, string>)["Idempotency-Key"];
    expect(posts).toHaveLength(4);
    expect(key(3)).toBe(key(1));
  });

  it("lets a refused chore be edited, which makes it a new chore with a new key", async () => {
    let attempt = 0;
    const calls = mockFetch((url) => {
      if (url === "/api/family/members") return { status: 200, body: MEMBERS };
      if (url === "/api/family/profiles") return { status: 200, body: PROFILES };
      if (url === "/api/chores/create") {
        attempt += 1;
        return attempt === 1 ? { status: 400, body: { error: "Invalid" } } : { status: 200, body: { chore: { id: `c${attempt}` } } };
      }
      return { status: 404, body: null };
    });
    render(<FirstChoresStep {...STEP} />);
    await screen.findAllByTestId("first-chore-row");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 3 chores" }));
    });
    await screen.findByText(/This chore was not added/);
    fireEvent.change(screen.getByRole("textbox", { name: "Chore 1" }), { target: { value: "Make the bed" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 1 chore" }));
    });
    const posts = calls.filter((c) => c.url === "/api/chores/create");
    const key = (i: number) => (posts[i].init?.headers as Record<string, string>)["Idempotency-Key"];
    expect(posts).toHaveLength(4);
    expect(key(3)).not.toBe(key(0));
    expect(JSON.parse(String(posts[3].init?.body)).title).toBe("Make the bed");
  });

  it("after a reload, keeps added chores and retries an unconfirmed one with its key, offering no new ideas", async () => {
    let attempt = 0;
    const handler: Handler = (url) => {
      if (url === "/api/family/members") return { status: 200, body: MEMBERS };
      if (url === "/api/family/profiles") return { status: 200, body: PROFILES };
      if (url === "/api/chores/create") {
        attempt += 1;
        return attempt === 2 ? { status: 502, body: null } : { status: 200, body: { chore: { id: `c${attempt}` } } };
      }
      return { status: 404, body: null };
    };
    const calls = mockFetch(handler);
    const first = render(<FirstChoresStep {...STEP} />);
    await screen.findAllByTestId("first-chore-row");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 3 chores" }));
    });
    await screen.findByText(/Not confirmed yet/);
    first.unmount();

    // The same tab reloads the step.
    const onDone = jest.fn();
    render(<FirstChoresStep {...STEP} onDone={onDone} />);
    await screen.findAllByTestId("first-chore-row");
    expect(screen.getAllByTestId("first-chore-row").map((r) => r.getAttribute("data-status"))).toEqual([
      "added",
      "uncertain",
      "added",
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add 1 chore" }));
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    const posts = calls.filter((c) => c.url === "/api/chores/create");
    const key = (i: number) => (posts[i].init?.headers as Record<string, string>)["Idempotency-Key"];
    expect(posts).toHaveLength(4);
    expect(key(3)).toBe(key(1));
  });

  it("adds an idea into a cleared row, and skipping moves on without saving", async () => {
    const calls = mockFetch((url) => {
      if (url === "/api/family/members") return { status: 200, body: MEMBERS };
      if (url === "/api/family/profiles") return { status: 200, body: PROFILES };
      return { status: 404, body: null };
    });
    const onSkip = jest.fn();
    render(<FirstChoresStep {...STEP} onDone={jest.fn()} onSkip={onSkip} />);
    await screen.findAllByTestId("first-chore-row");
    fireEvent.change(screen.getByRole("textbox", { name: "Chore 2" }), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Feed the pet" }));
    expect(screen.getByRole("textbox", { name: "Chore 2" })).toHaveValue("Feed the pet");

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.url === "/api/chores/create")).toBe(false);
  });

  it("says so and offers a retry when the household cannot be read", async () => {
    mockFetch(() => ({ status: 500, body: null }));
    render(<FirstChoresStep {...STEP} onDone={jest.fn()} />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("FirstCalendarStep", () => {
  it("adds a pasted calendar link, refreshes it, and then offers Today", async () => {
    const calls = mockFetch((url) => {
      if (url === "/api/calendar/connections") return { status: 404, body: null };
      if (url === "/api/calendar/subscriptions") return { status: 201, body: { subscription: { id: "s1" } } };
      return { status: 200, body: {} };
    });
    render(<FirstCalendarStep />);
    expect(screen.getByRole("link", { name: "Skip for now" }).getAttribute("href")).toBe("/dashboard/today");
    // One field: the calendar is named "Family calendar" and can be renamed in Settings.
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Calendar link"), {
      target: { value: "webcal://p01-caldav.icloud.com/published/2/abc" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add calendar" }));
    });
    await screen.findByText(/Calendar added/);
    const post = calls.find((c) => c.url === "/api/calendar/subscriptions");
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      name: "Family calendar",
      url: "webcal://p01-caldav.icloud.com/published/2/abc",
    });
    expect(calls.some((c) => c.url === "/api/calendar/subscriptions/s1/refresh")).toBe(true);
    expect(screen.getByRole("link", { name: "Go to Today" }).getAttribute("href")).toBe("/dashboard/today");
    // Two-way sync is off on this server: no connect buttons.
    expect(screen.queryByRole("button", { name: /Connect/ })).toBeNull();
  });

  it("keeps the link and says so when the calendar is refused", async () => {
    mockFetch((url) => {
      if (url === "/api/calendar/subscriptions") return { status: 400, body: { error: "Invalid URL" } };
      return { status: 404, body: null };
    });
    render(<FirstCalendarStep />);
    fireEvent.change(screen.getByLabelText("Calendar link"), { target: { value: "https://example.test/x.ics" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Add calendar" }));
    });
    await screen.findByText(/Could not add this calendar/);
    expect(screen.getByLabelText("Calendar link")).toHaveValue("https://example.test/x.ics");
  });

  it("offers two-way sync only for the providers the server lists", async () => {
    mockFetch((url) => {
      if (url === "/api/calendar/connections")
        return { status: 200, body: { providers: [{ id: "google", label: "Google Calendar" }], connections: [] } };
      return { status: 404, body: null };
    });
    render(<FirstCalendarStep />);
    expect(await screen.findByRole("button", { name: "Connect Google Calendar" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Outlook/ })).toBeNull();
  });

  it("reads only known providers", () => {
    expect(readSyncProviders({ providers: [{ id: "google", label: "G" }, { id: "yahoo", label: "Y" }, { id: "microsoft", label: "" }] })).toEqual([
      { id: "google", label: "G" },
    ]);
    expect(readSyncProviders(null)).toEqual([]);
  });
});
