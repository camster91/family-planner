/**
 * @jest-environment jsdom
 */
// Onboarding for a signed-in member with no household. A child, teen or second
// parent who registered without their invite link must be able to reach the
// join page from here, not only "Create Family".
import * as React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@/i18n";
import {
  serverRenderThenHydrate,
  type Hydrated,
} from "@/components/ui/__tests__/ssr-hydration";

jest.mock("next/navigation", () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    refresh: jest.fn(),
  }),
}));

import OnboardingFlow from "../OnboardingFlow";

describe("OnboardingFlow", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });
  it("opens straight on naming the family, with the welcome line folded in", () => {
    render(<OnboardingFlow userId="u1" />);
    // No button-only welcome screen before the first real step.
    expect(screen.queryByRole("button", { name: /get started/i })).toBeNull();
    expect(screen.queryByRole("heading", { name: /welcome to/i })).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Create your family" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/create a shared place for your household/i),
    ).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /family name/i })).toBeTruthy();
    // Four steps: name the family, add everyone, three chores, a calendar.
    expect(
      screen.getByLabelText("Onboarding progress").children,
    ).toHaveLength(4);
  });

  it("fills in a family name from the person's first name, so step 1 is one tap", async () => {
    global.fetch = jest.fn(
      () => new Promise(() => {}),
    ) as unknown as typeof fetch;
    render(<OnboardingFlow userId="u1" personName="  Sam Rivera " />);
    const name = screen.getByRole("textbox", {
      name: /family name/i,
    }) as HTMLInputElement;
    expect(name.value).toBe("Sam's family");
    fireEvent.click(screen.getByRole("button", { name: /create family/i }));
    expect(fetch).toHaveBeenCalledWith(
      "/api/family",
      expect.objectContaining({
        body: JSON.stringify({ name: "Sam's family" }),
      }),
    );
  });

  it("keeps what the parent types instead of the suggested name", async () => {
    render(<OnboardingFlow userId="u1" personName="Sam Rivera" />);
    const name = screen.getByRole("textbox", {
      name: /family name/i,
    }) as HTMLInputElement;
    await userEvent.clear(name);
    await userEvent.type(name, "The Riveras");
    expect(name.value).toBe("The Riveras");
  });

  it("suggests the family name in Spanish", () => {
    render(
      <I18nProvider locale="es">
        <OnboardingFlow userId="u1" personName="Sam Rivera" />
      </I18nProvider>,
    );
    expect(
      (screen.getByRole("textbox", { name: /nombre de la familia/i }) as HTMLInputElement)
        .value,
    ).toBe("Familia de Sam");
  });

  it("asks for a name, not a retry, when the family name is empty", async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    render(<OnboardingFlow userId="u1" />);
    expect(
      (screen.getByRole("textbox", { name: /family name/i }) as HTMLInputElement)
        .value,
    ).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /create family/i }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Type a name for your family.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("offers joining an existing family next to creating one", async () => {
    render(<OnboardingFlow userId="u1" />);
    expect(screen.getByRole("button", { name: /create family/i })).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: /join an existing family/i })
        .getAttribute("href"),
    ).toBe("/join");
  });

  it("keeps the server create button inert until hydration, then enables it", () => {
    jest.useFakeTimers();
    let hydrated: Hydrated | null = null;
    try {
      hydrated = serverRenderThenHydrate(<OnboardingFlow userId="u1" />, {
        serverNow: new Date("2026-10-29T12:00:00.000Z"),
        clientNow: new Date("2026-10-29T12:00:01.000Z"),
      });
      expect(hydrated.html).toContain('aria-busy="true"');
      expect(hydrated.html).toContain("disabled");

      const create = screen.getByRole("button", { name: /create family/i });
      expect(create).toBeEnabled();
      expect(create.getAttribute("aria-busy")).toBeNull();
    } finally {
      hydrated?.unmount();
      jest.useRealTimers();
    }
  });
});

describe("family creation next step", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  async function enterFamily() {
    const view = render(<OnboardingFlow userId="u1" />);
    await userEvent.type(
      screen.getByRole("textbox", { name: /family name/i }),
      "Our Family",
    );
    return view;
  }

  it("owns creation immediately across same-turn Enter and click, and ignores composing Enter", async () => {
    let finish!: (value: unknown) => void;
    global.fetch = jest.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    ) as unknown as typeof fetch;
    await enterFamily();
    const name = screen.getByRole("textbox", { name: /family name/i });
    const create = screen.getByRole("button", { name: /create family/i });
    fireEvent.keyDown(name, { key: "Enter", isComposing: true });
    expect(fetch).not.toHaveBeenCalled();
    act(() => {
      fireEvent.keyDown(name, { key: "Enter" });
      fireEvent.click(create);
      fireEvent.keyDown(name, { key: "Enter" });
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () =>
      finish({
        ok: false,
        status: 422,
        json: async () => ({ error: "Fixture rejection" }),
      }),
    );
    expect((name as HTMLInputElement).value).toBe("Our Family");
    expect(
      (
        screen.getByRole("button", {
          name: /create family/i,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  });

  it.each(["fetch", "body"] as const)(
    "bounds an ambiguous create readback with a stalled %s, retaining draft without another create",
    async (stalled) => {
      const view = await enterFamily();
      jest.useFakeTimers();
      let completeLate!: (value: any) => void;
      const late = new Promise<any>((resolve) => {
        completeLate = resolve;
      });
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/family")
          throw new Error("Ambiguous create");
        if (String(input) === "/api/auth/me")
          return stalled === "fetch" ? late : { ok: true, json: () => late };
        throw new Error("Unexpected fixture request");
      }) as unknown as typeof fetch;
      try {
        await act(async () => {
          fireEvent.click(
            screen.getByRole("button", { name: /create family/i }),
          );
        });
        await act(async () => {
          jest.advanceTimersByTime(2501);
        });
        expect(
          screen.queryByRole("heading", { name: /add everyone/i }),
        ).toBeNull();
        expect(
          (
            screen.getByRole("textbox", {
              name: /family name/i,
            }) as HTMLInputElement
          ).value,
        ).toBe("Our Family");
        expect(
          (
            screen.getByRole("button", {
              name: /create family/i,
            }) as HTMLButtonElement
          ).disabled,
        ).toBe(false);
        expect(
          (fetch as jest.Mock).mock.calls.filter(
            ([url]) => url === "/api/family",
          ),
        ).toHaveLength(1);
        await act(async () =>
          completeLate(
            stalled === "fetch"
              ? {
                  ok: true,
                  json: async () => ({ user: { family_id: "late-household" } }),
                }
              : { user: { family_id: "late-household" } },
          ),
        );
        expect(
          screen.queryByRole("heading", { name: /add everyone/i }),
        ).toBeNull();
      } finally {
        view.unmount();
        await act(async () => {
          jest.runAllTimers();
        });
        jest.useRealTimers();
      }
    },
  );

  it("prompts adding everyone after the successful canonical creation", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ family: { id: "f1" } }),
    });
    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(
      await screen.findByRole("heading", { name: /add everyone/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /invite an account/i }),
    ).toBeTruthy();
    // No profile support here: the no-email card is hidden, not a dead end.
    expect(
      screen.queryByRole("heading", { name: "No phone or email" }),
    ).toBeNull();
    expect(screen.queryByText(/unavailable/i)).toBeNull();
    // One way on, to the chores step; not "Finish later" and "Continue to Today" side by side.
    expect(screen.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Done" })).toBeNull();
    expect(screen.queryByRole("link", { name: /finish later/i })).toBeNull();
    // The household exists now: a reload resumes here, not on Today.
    expect(window.location.pathname + window.location.search).toBe(
      "/dashboard/welcome?step=people",
    );
    expect(
      screen.queryByRole("link", { name: /continue to today/i }),
    ).toBeNull();
    expect(fetch).toHaveBeenCalledWith(
      "/api/family",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ name: "Our Family" }),
      }),
    );
  });

  it("retains the draft on server failure and permits retry", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: "Try again" }),
    });
    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(await screen.findByText("Try again")).toBeTruthy();
    expect(
      (
        screen.getByRole("textbox", {
          name: /family name/i,
        }) as HTMLInputElement
      ).value,
    ).toBe("Our Family");
    expect(screen.queryByRole("heading", { name: /add everyone/i })).toBeNull();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: /create family/i,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    );
  });

  it("shows the no-login profile choice when the authenticated parent profile surface succeeds", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/family")
        return { ok: true, json: async () => ({ family: { id: "f1" } }) };
      if (url === "/api/family/profiles")
        return { ok: true, json: async () => ({ profiles: [] }) };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(
      await screen.findByRole("button", { name: /add a household profile/i }),
    ).toBeTruthy();
    expect(
      screen.getByText(/can get chores but can't sign in/i),
    ).toBeTruthy();
  });

  it("sends an account invite from the Add Everyone choice and refreshes the roster", async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push(url);
        if (url === "/api/family")
          return { ok: true, json: async () => ({ family: { id: "f1" } }) };
        if (url === "/api/capabilities")
          return {
            ok: true,
            json: async () => ({
              contract: "herewoven.capabilities.v1",
              memberProtocols: [1],
              queueContainerVersion: 1,
              queueActions: [],
            }),
          };
        if (url === "/api/family/invites" && init?.method === "POST")
          return {
            ok: true,
            json: async () => ({
              success: true,
              invite: {
                email: "kid@example.com",
                role: "child",
                expires_at: "2026-10-20T00:00:00.000Z",
              },
            }),
          };
        if (url === "/api/family/members")
          return {
            ok: true,
            json: async () => ({ members: [{ id: "parent" }] }),
          };
        return { ok: true, json: async () => ({}) };
      },
    ) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    await screen.findByRole("button", { name: /invite an account/i });
    await userEvent.click(
      screen.getByRole("button", { name: /invite an account/i }),
    );
    await userEvent.type(screen.getByLabelText("Email"), "kid@example.com");
    // No silent default: nothing is picked and Send stays off until a role is.
    for (const role of ["Parent", "Teen", "Child"])
      expect(
        (screen.getByRole("radio", { name: role }) as HTMLInputElement)
          .checked,
      ).toBe(false);
    expect(
      screen.getByRole("button", { name: /send invite/i }),
    ).toBeDisabled();
    await userEvent.click(screen.getByRole("radio", { name: "Child" }));
    await userEvent.click(screen.getByRole("button", { name: /send invite/i }));

    expect(await screen.findByText(/invite sent/i)).toBeTruthy();
    expect(calls).toContain("/api/family/invites");
    expect(calls).toContain("/api/family/members");
    expect(
      JSON.parse(
        String(
          (global.fetch as jest.Mock).mock.calls.find(
            ([url]) => url === "/api/family/invites",
          )[1].body,
        ),
      ),
    ).toEqual({ email: "kid@example.com", role: "child" });
  });

  it("requires a canonical family id and reconciles a committed server error without a second create", async () => {
    const calls: string[] = [];
    let createAttempts = 0;
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/family") {
        createAttempts += 1;
        return {
          ok: false,
          status: 500,
          json: async () => ({ error: "The response was interrupted" }),
        };
      }
      if (url === "/api/auth/me")
        return { ok: true, json: async () => ({ user: { family_id: "f1" } }) };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(
      await screen.findByRole("heading", { name: /add everyone/i }),
    ).toBeTruthy();
    expect(createAttempts).toBe(1);
    expect(calls.filter((url) => url === "/api/auth/me")).toHaveLength(1);
  });

  it("does not advance on a malformed successful family response", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/family")
        return {
          ok: true,
          status: 200,
          json: async () => ({ family: { name: "Our Family" } }),
        };
      if (url === "/api/auth/me")
        return {
          ok: true,
          status: 200,
          json: async () => ({ user: { family_id: null } }),
        };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /unexpected family response/i,
    );
    expect(screen.queryByRole("heading", { name: /add everyone/i })).toBeNull();
    expect(screen.getByRole("textbox", { name: /family name/i })).toBeTruthy();
  });

  it("keeps the draft and reports unknown reconciliation after a transport failure", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/family") throw new Error("connection lost");
      if (url === "/api/auth/me") throw new Error("session check unavailable");
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not confirm/i,
    );
    expect(screen.queryByRole("heading", { name: /add everyone/i })).toBeNull();
    expect(
      (
        screen.getByRole("textbox", {
          name: /family name/i,
        }) as HTMLInputElement
      ).value,
    ).toBe("Our Family");
  });

  it("advances after a malformed success only when auth reconciliation confirms the family", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/family")
        return { ok: true, status: 200, json: async () => ({}) };
      if (url === "/api/auth/me")
        return {
          ok: true,
          status: 200,
          json: async () => ({ user: { family_id: "f1" } }),
        };
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(
      await screen.findByRole("heading", { name: /add everyone/i }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the invite draft when a 2xx response lacks the confirmed invite envelope", async () => {
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/family")
          return {
            ok: true,
            status: 200,
            json: async () => ({ family: { id: "f1" } }),
          };
        if (url === "/api/family/invites" && init?.method === "POST")
          return {
            ok: true,
            status: 200,
            json: async () => ({ success: true }),
          };
        return { ok: true, status: 200, json: async () => ({}) };
      },
    ) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: /invite an account/i }),
    );
    const emailInput = screen.getByLabelText("Email") as HTMLInputElement;
    await userEvent.type(emailInput, "kid@example.com");
    await userEvent.click(screen.getByRole("radio", { name: "Child" }));
    await userEvent.click(screen.getByRole("button", { name: /send invite/i }));

    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not send the invite/i,
    );
    expect((screen.getByLabelText("Email") as HTMLInputElement).value).toBe(
      "kid@example.com",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("marks the roster stale when a committed invite body stalls and exposes a retry", async () => {
    const user = userEvent.setup();
    global.fetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/family")
          return {
            ok: true,
            status: 200,
            json: async () => ({ family: { id: "f1" } }),
          };
        if (url === "/api/family/profiles")
          return {
            ok: false,
            status: 409,
            json: async () => ({ error: "unsupported" }),
          };
        if (url === "/api/family/invites" && init?.method === "POST")
          return {
            ok: true,
            status: 201,
            json: async () => ({
              success: true,
              invite: {
                email: "kid@example.com",
                role: "child",
                expires_at: "2026-10-20T00:00:00.000Z",
              },
            }),
          };
        if (url === "/api/family/members")
          return {
            ok: true,
            status: 200,
            json: () => new Promise<never>(() => {}),
          };
        return { ok: true, status: 200, json: async () => ({}) };
      },
    ) as unknown as typeof fetch;

    await enterFamily();
    await user.click(screen.getByRole("button", { name: /create family/i }));
    await user.click(
      await screen.findByRole("button", { name: /invite an account/i }),
    );
    await user.type(screen.getByLabelText("Email"), "kid@example.com");
    await user.click(screen.getByRole("radio", { name: "Child" }));
    await user.click(screen.getByRole("button", { name: /send invite/i }));
    expect(await screen.findByText(/invite sent/i)).toBeTruthy();

    await waitFor(
      () => expect(screen.getByText(/roster is not current yet/i)).toBeTruthy(),
      { timeout: 4000 },
    );
    expect(
      screen.getByRole("button", { name: /refresh roster/i }),
    ).toBeTruthy();
  });

  it("reconciles an ambiguous family create without issuing a second create", async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/family")
        throw new Error("connection lost after commit");
      if (url === "/api/auth/me")
        return { ok: true, json: async () => ({ user: { family_id: "f1" } }) };
      if (url === "/api/capabilities")
        return {
          ok: true,
          json: async () => ({
            contract: "herewoven.capabilities.v1",
            memberProtocols: [1],
            queueContainerVersion: 1,
            queueActions: [],
          }),
        };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    await enterFamily();
    await userEvent.click(
      screen.getByRole("button", { name: /create family/i }),
    );
    expect(
      await screen.findByRole("heading", { name: /add everyone/i }),
    ).toBeTruthy();
    expect(calls.filter((url) => url === "/api/family")).toHaveLength(1);
    expect(calls).toContain("/api/auth/me");
    expect(screen.getByText(/family was created/i)).toBeTruthy();
  });

  it("uses the localized Add Everyone copy without changing account/profile meaning", async () => {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/family")
        return { ok: true, json: async () => ({ family: { id: "f1" } }) };
      if (String(input) === "/api/capabilities")
        return {
          ok: true,
          json: async () => ({
            contract: "herewoven.capabilities.v1",
            memberProtocols: [1],
            queueContainerVersion: 1,
            queueActions: [],
          }),
        };
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;

    render(
      <I18nProvider locale="es">
        <OnboardingFlow userId="u1" />
      </I18nProvider>,
    );
    await userEvent.type(
      screen.getByRole("textbox", { name: /nombre de la familia/i }),
      "Nuestra familia",
    );
    await userEvent.click(
      screen.getByRole("button", { name: /crear familia/i }),
    );
    expect(
      await screen.findByRole("heading", {
        name: /añade a todas las personas/i,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /invitar una cuenta/i }),
    ).toBeTruthy();
    expect(
      screen.getByText(/enlace por correo para crear su propio inicio de sesión/i),
    ).toBeTruthy();
  });
});

describe("first run after the household exists", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.history.replaceState(null, "", "/");
  });

  it("goes from adding people to the chores step, keeping the step in the address", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => null,
    });
    render(<OnboardingFlow userId="u1" initialStep={2} />);
    expect(screen.getByRole("heading", { name: /add everyone/i })).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(
      await screen.findByRole("heading", { name: "Add three chores" }),
    ).toBeTruthy();
    expect(window.location.search).toBe("?step=chores");
    // The third progress dot is the current step.
    const dots = screen.getByLabelText("Onboarding progress").children;
    expect(dots[2].getAttribute("aria-current")).toBe("step");
  });

  it("skips the chores to the calendar, whose last way out is Today", async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => null,
    });
    render(<OnboardingFlow userId="u1" initialStep={3} />);
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(
      await screen.findByRole("heading", { name: "Bring in your calendar" }),
    ).toBeTruthy();
    expect(window.location.search).toBe("?step=calendar");
    expect(
      screen.getByRole("link", { name: "Skip for now" }).getAttribute("href"),
    ).toBe("/dashboard/today");
  });
});
