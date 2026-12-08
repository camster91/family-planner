import { CALENDAR_OWNER_HEADER } from "@/lib/calendar-read-owner";
import { calendarReadOwnerFixture } from "@/__tests__/helpers/calendar-read-owner";
// Two-household isolation for /api/events (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as events from "../route";
import { db, req, fakePrisma, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";

const newEvent = { title: "Swim", start_time: "2026-10-01T10:00:00.000Z", event_type: "sports" };

describe("events — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await events.GET(req())).status).toBe(401);
    expect((await events.POST(req({ body: newEvent }))).status).toBe(401);
    expect((await events.PATCH(req({ body: { eventId: "event-a", title: "x" } }))).status).toBe(401);
    expect((await events.DELETE(req({ body: { eventId: "event-a" } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
});

describe("events: all day", () => {
  beforeEach(() => db.reset());
  const day = { title: "Field trip", start_time: "2026-10-01T04:00:00.000Z", end_time: "2026-10-02T03:59:00.000Z", event_type: "school" };
});

// Authored UNRUN: foreign existence and malformed targets do not become list reads.
// Authored UNRUN: relationship labels are scoped independently of scalar history.
// Authored UNRUN: optional comparison headers preserve old clients, never grant access.
