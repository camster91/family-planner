// Legacy analytics sink and page-view retention (#136, #140), on the D1
// harness: the sink never stores an Activity row, and a signed-in member's
// call only prunes that household's legacy rows past the retention window.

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

import { json, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import { LEGACY_ANALYTICS_RETENTION_MS } from "@/lib/legacy-analytics";
import { POST as track } from "../event/route";

const DAY = 24 * 60 * 60 * 1000;

describe("POST /api/analytics/event — compatibility", () => {
  const d1 = useD1();

  function addActivity(id: string, family: "A" | "B", type: string, ageMs: number) {
    d1.insert("Activity", {
      id,
      family_id: `family-${family}`,
      user_id: `parent-${family.toLowerCase()}`,
      type,
      title: type.replace(/^event_/, ""),
      description: type !== "event_created" && type.startsWith("event_") ? JSON.stringify({ path: "/dashboard/lists/list-123?x=1" }) : null,
      metadata: null,
      created_at: new Date(Date.now() - ageMs),
    });
  }
  const ids = () => d1.all<{ id: string }>('SELECT id FROM "Activity" ORDER BY id').map((a) => a.id);
  const send = (as: string | null, body?: unknown) => {
    mockSessionAs = as;
    return track(routeRequest("/api/analytics/event", { as, method: "POST", body }));
  };

  beforeEach(() => {
    d1.seed.household({
      id: "family-A",
      members: [{ id: "parent-a", role: "parent" }, { id: "child-a", role: "child" }],
    });
    d1.seed.household({ id: "family-B", members: [{ id: "parent-b", role: "parent" }] });
    // Recent legacy rows and a real feed row: never touched by the sink.
    addActivity("recent-view-a", "A", "event_page_view", DAY);
    addActivity("created-a", "A", "event_created", LEGACY_ANALYTICS_RETENTION_MS + DAY);
  });

  it("400 for invalid JSON", async () => {
    mockSessionAs = "parent-a";
    const res = await track(
      routeRequest("/api/analytics/event", { as: "parent-a", method: "POST", body: "{not json", headers: { "content-type": "application/json" } }),
    );
    expect(res.status).toBe(400);
  });

  it("400 for a missing or non-string event name", async () => {
    expect((await send("parent-a", {})).status).toBe(400);
    expect((await send("parent-a", { event: 42 })).status).toBe(400);
    expect((await send("parent-a", null)).status).toBe(400);
  });

  it("200 for anonymous callers, with no database write", async () => {
    addActivity("old-view-a", "A", "event_page_view", LEGACY_ANALYTICS_RETENTION_MS + DAY);
    const before = snapshotRows(d1);
    const res = await json(await send(null, { event: "page_view", path: "/x" }));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, skipped: true, reason: "anonymous" });
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("200 for a signed-in member, ignores path, metadata and unknown fields, and stores nothing", async () => {
    const before = ids();
    const res = await json(
      await send("child-a", {
        event: "page_view",
        path: "/dashboard/lists/list-secret-id?q=private",
        metadata: { note: "private text" },
        future_field: true,
      }),
    );
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, skipped: true, reason: "not_stored" });
    expect(ids()).toEqual(before);
    expect(JSON.stringify(d1.all('SELECT * FROM "Activity"'))).not.toContain("list-secret-id");
    expect(JSON.stringify(d1.all('SELECT * FROM "Activity"'))).not.toContain("private text");
  });

  it("any event name is accepted with 200 and stored nowhere", async () => {
    const before = ids();
    const res = await send("parent-a", { event: "cta_click", metadata: { label: "Start" } });
    expect(res.status).toBe(200);
    expect(ids()).toEqual(before);
    expect(d1.count("Activity", "type = ?", "event_cta_click")).toBe(0);
  });
});
