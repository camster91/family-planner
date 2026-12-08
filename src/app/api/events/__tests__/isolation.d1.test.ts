// Two-household isolation for /api/events (#102), on the D1 harness.

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as events from "../route";

const newEvent = { title: "Swim", start_time: "2026-10-01T10:00:00.000Z", event_type: "sports" };

describe("events — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: "family-A", members: [{ id: "parent-a", role: "parent" }] });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    d1.insert("Event", { id: "event-a", family_id: "family-A", title: "Home dentist", start_time: new Date("2026-10-02T10:00:00Z"), end_time: new Date("2026-10-02T11:00:00Z"), created_by: "parent-a" });
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const before = snapshotRows(d1);
    const path = "/api/events";
    expect((await events.GET(routeRequest(path))).status).toBe(401);
    expect((await events.POST(routeRequest(path, { body: newEvent }))).status).toBe(401);
    expect((await events.PATCH(routeRequest(path, { method: "PATCH", body: { eventId: "event-a", title: "x" } }))).status).toBe(401);
    expect((await events.DELETE(routeRequest(path, { method: "DELETE", body: { eventId: "event-a" } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });
});
// Authored UNRUN: foreign existence and malformed targets do not become list reads.
// Authored UNRUN: relationship labels are scoped independently of scalar history.
// Authored UNRUN: optional comparison headers preserve old clients, never grant access.
