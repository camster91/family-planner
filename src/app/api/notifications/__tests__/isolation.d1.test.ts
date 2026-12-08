// Two-household isolation for /api/notifications (#102) on D1. An
// unauthenticated call on every handler is a 401 and leaves every table
// unchanged (no notification created, read or cleared).
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as notifications from "../route";

const FAM = "notd1-family";
const FAM2 = "notd1-family-2";
const PARENT = "notd1-parent";
const CHILD = "notd1-child";
const OTHER = "notd1-other";

const note = { userId: CHILD, title: "Hi", message: "Dinner", type: "system" };

describe("notifications — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, members: [{ id: PARENT, role: "parent" }, { id: CHILD, role: "child" }] });
    d1.seed.household({ id: FAM2, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Notification", [
      { id: "notd1-note", user_id: PARENT, title: "Home reminder", message: "Home dinner", type: "system" },
      { id: "notd1-note-2", user_id: OTHER, title: "FOREIGN reminder", message: "FOREIGN dinner", type: "system" },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    expect((await notifications.GET(routeRequest("/api/notifications"))).status).toBe(401);
    expect((await notifications.POST(routeRequest("/api/notifications", { body: note }))).status).toBe(401);
    expect((await notifications.PATCH(routeRequest("/api/notifications", { method: "PATCH", body: { markAll: true } }))).status).toBe(401);
    expect((await notifications.DELETE(routeRequest("/api/notifications", { method: "DELETE", body: { clearAll: true } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in member reads only their own notifications", async () => {
    const res = await notifications.GET(routeRequest("/api/notifications", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home reminder");
    expect(text).not.toContain("FOREIGN");
  });
});
