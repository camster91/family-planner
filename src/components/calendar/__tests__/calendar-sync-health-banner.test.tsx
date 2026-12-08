/** @jest-environment jsdom */
// Parent-facing "a connected calendar is not syncing" banner: shown only for
// connections the server marks as needing attention, with a Reconnect / Check
// action into Settings; nothing for healthy calendars, a refused (kid) or
// disabled (404) API, or a network error. English and Spanish.
import * as React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@/i18n";
import CalendarSyncHealthBanner, {
  SYNC_SETTINGS_HREF,
  syncIssues,
} from "../CalendarSyncHealthBanner";
import {
  calendarSyncHealthEnglish,
  calendarSyncHealthSpanish,
} from "@/i18n/calendar-sync-health";

const base = {
  provider: "google",
  provider_label: "Google Calendar",
  calendar_id: "primary",
  status: "ok",
  owner: { id: "parent-a", name: "Alex" },
  is_mine: true,
};

function mockFetch(response: { status: number; body?: unknown } | Error) {
  global.fetch = jest.fn(async () => {
    if (response instanceof Error) throw response;
    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      json: async () => response.body,
    };
  }) as unknown as typeof fetch;
}

function renderBanner(locale: "en" | "es" = "en") {
  return render(
    <I18nProvider locale={locale}>
      <CalendarSyncHealthBanner />
    </I18nProvider>,
  );
}

afterEach(() => jest.restoreAllMocks());

it("asks the member who connected a revoked calendar to reconnect it", async () => {
  mockFetch({ status: 200, body: { connections: [
    { ...base, id: "c1", status: "reauth_required", health: "needs_reconnect" },
    { ...base, id: "c2", provider: "microsoft", provider_label: "Outlook", health: "ok" },
  ] } });
  renderBanner();
  expect(await screen.findByText(calendarSyncHealthEnglish.title)).toBeTruthy();
  expect(screen.getByText(/Google Calendar lost access/)).toBeTruthy();
  expect(screen.queryByText(/Outlook/)).toBeNull();
  const link = screen.getByRole("link", { name: "Reconnect" });
  expect(link.getAttribute("href")).toBe(SYNC_SETTINGS_HREF);
  expect(global.fetch).toHaveBeenCalledWith("/api/calendar/connections", expect.anything());
});

it("names who must reconnect another parent's calendar, and lists failing and stale ones", async () => {
  mockFetch({ status: 200, body: { connections: [
    { ...base, id: "c1", is_mine: false, owner: { id: "p2", name: "Sam" }, health: "needs_reconnect" },
    { ...base, id: "c2", provider_label: "Outlook", health: "failing" },
    { ...base, id: "c3", provider_label: "iCloud Calendar", health: "stale" },
  ] } });
  renderBanner();
  expect(await screen.findByText("3 connected calendars are not syncing")).toBeTruthy();
  expect(screen.getByText("Sam needs to reconnect Google Calendar.")).toBeTruthy();
  expect(screen.getByText(/Outlook keeps failing to sync/)).toBeTruthy();
  expect(screen.getByText(/iCloud Calendar has not synced in over a week/)).toBeTruthy();
  // Nothing the viewer can reconnect themselves: the action is "Check calendars".
  expect(screen.getByRole("link", { name: "Check calendars" })).toBeTruthy();
});

it("speaks Spanish", async () => {
  mockFetch({ status: 200, body: { connections: [{ ...base, id: "c1", health: "needs_reconnect" }] } });
  renderBanner("es");
  expect(await screen.findByText(calendarSyncHealthSpanish.title)).toBeTruthy();
  expect(screen.getByRole("link", { name: calendarSyncHealthSpanish.reconnect })).toBeTruthy();
});

it.each([
  ["healthy calendars", { status: 200, body: { connections: [{ ...base, id: "c1", health: "ok" }, { ...base, id: "c2", health: "setup" }] } }],
  ["a teen or child (403)", { status: 403, body: { error: "Forbidden" } }],
  ["calendar sync switched off (404)", { status: 404, body: { error: "Not found" } }],
  ["an older server without health", { status: 200, body: { connections: [{ ...base, id: "c1", status: "error" }] } }],
] as const)("renders nothing for %s", async (_label, response) => {
  mockFetch(response);
  const { container } = renderBanner();
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
  expect(container.textContent).toBe("");
});

it("renders nothing when the request fails", async () => {
  mockFetch(new Error("offline"));
  const { container } = renderBanner();
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 0));
  expect(container.textContent).toBe("");
});

it("syncIssues ignores malformed rows", () => {
  expect(syncIssues(null)).toEqual([]);
  expect(syncIssues([{ id: "x", health: "failing" }, "nope"])).toEqual([]);
});
