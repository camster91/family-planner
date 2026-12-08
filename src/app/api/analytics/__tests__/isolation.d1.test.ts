// Two-household isolation for /api/analytics and /api/analytics/event (#102),
// on the D1 harness.

// The event route reads the session through next/headers (getServerActor).
let mockSessionAs: string | null = null;
jest.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "session_token" && mockSessionAs
        ? { value: require("@/__tests__/helpers/d1-harness").sessionToken(mockSessionAs) }
        : undefined,
  }),
  headers: async () => new Headers(),
}));

import { routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { LEGACY_ANALYTICS_RETENTION_MS } from "@/lib/legacy-analytics";
import { GET } from "../route";
import { POST as track } from "../event/route";

const OLD = new Date(Date.now() - LEGACY_ANALYTICS_RETENTION_MS - 24 * 60 * 60 * 1000);

describe("analytics — two households", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({
      id: "family-A",
      members: [{ id: "parent-a", role: "parent" }, { id: "child-a", role: "child" }],
    });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    // A legacy page-view row past retention in each household.
    d1.insert("Activity", [
      { id: "old-view-a", family_id: "family-A", user_id: "parent-a", type: "event_page_view", title: "page_view", created_at: OLD },
      { id: "old-view-b", family_id: "family-B", user_id: "parent-b", type: "event_page_view", title: "page_view", created_at: OLD },
    ]);
  });

  it("GET returns 401 without a session", async () => {
    const before = snapshotRows(d1);
    expect((await GET(routeRequest("/api/analytics"))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("event POST is a no-op for anonymous callers", async () => {
    const before = snapshotRows(d1);
    mockSessionAs = null;
    const res = await track(routeRequest("/api/analytics/event", { body: { event: "page_view" } }));
    expect(res.status).toBe(200);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("event POST stores nothing and never touches another family, even with a smuggled family", async () => {
    mockSessionAs = "child-a";
    const res = await track(routeRequest("/api/analytics/event", { as: "child-a", body: { event: "page_view", family_id: "family-B" } }));
    expect(res.status).toBe(200);
    // Only the caller's own household is pruned; nothing new is stored.
    expect(d1.all('SELECT id, family_id FROM "Activity" ORDER BY id')).toEqual([{ id: "old-view-b", family_id: "family-B" }]);
  });
});
