// Two-household isolation for /api/messages (#102) on D1. The messages
// feature is enabled on both seeded households (the mutation effect repeats
// the feature check), so a 401 here is the session check, not the gate.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as messages from "../route";

const FAM = "msgd1-family";
const FAM2 = "msgd1-family-2";
const PARENT = "msgd1-parent";
const OTHER = "msgd1-other";

describe("messages — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { messages: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { messages: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Message", [
      { id: "msgd1-message", family_id: FAM, sender_id: PARENT, content: "Home hello" },
      { id: "msgd1-message-2", family_id: FAM2, sender_id: OTHER, content: "FOREIGN hello" },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    expect((await messages.GET(routeRequest("/api/messages"))).status).toBe(401);
    expect((await messages.POST(routeRequest("/api/messages", { body: { content: "hi" } }))).status).toBe(401);
    expect((await messages.PATCH(routeRequest("/api/messages", { method: "PATCH", body: { markAll: true } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's messages", async () => {
    const res = await messages.GET(routeRequest("/api/messages", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home hello");
    expect(text).not.toContain("FOREIGN");
  });
});
