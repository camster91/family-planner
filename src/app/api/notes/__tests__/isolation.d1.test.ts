// Two-household isolation for /api/notes and /api/notes/[id] (#102) on D1.
// The notes feature is enabled on both households through the real gate, so
// a 401 here is the session check.
import { routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as notes from "../route";
import * as note from "../[id]/route";

const FAM = "noted1-family";
const FAM2 = "noted1-family-2";
const PARENT = "noted1-parent";
const OTHER = "noted1-other";
const NOTE = "noted1-note";

describe("notes — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { notes: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { notes: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("PinnedNote", [
      { id: NOTE, family_id: FAM, title: "Home wifi", body: "Home password", created_by: PARENT },
      { id: "noted1-note-2", family_id: FAM2, title: "FOREIGN wifi", body: "FOREIGN password", created_by: OTHER },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    expect((await notes.GET(routeRequest("/api/notes"))).status).toBe(401);
    expect((await notes.POST(routeRequest("/api/notes", { body: { title: "x" } }))).status).toBe(401);
    expect((await note.PATCH(routeRequest("/api/notes/x", { method: "PATCH", body: { id: NOTE, title: "x" } }))).status).toBe(401);
    expect((await note.DELETE(routeRequest("/api/notes/x", { method: "DELETE", body: { id: NOTE } }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent reads only their own household's notes", async () => {
    const res = await notes.GET(routeRequest("/api/notes", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home wifi");
    expect(text).not.toContain("FOREIGN");
  });
});
