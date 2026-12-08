// GET /api/lists/[id]/version on D1: a person session is required before any
// version read or rate-limit operation (no RateLimitEntry row is created).
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import { GET } from "../[id]/version/route";

const FAM = "lverd1-family";
const PARENT = "lverd1-parent";
const LIST = "lverd1-list";

describe("list version on D1", () => {
  const d1 = useD1();
  const call = (as: string | null, id = LIST) => GET(routeRequest(`/api/lists/${id}/version`, { as }), params({ id }));

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { lists: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.insert("List", { id: LIST, family_id: FAM, name: "Groceries", type: "grocery", created_by: PARENT });
  });

  it("requires a person session before any version read or rate-limit operation", async () => {
    const before = snapshotRows(d1);
    expect((await call(null)).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
    expect(d1.count("RateLimitEntry")).toBe(0);
  });

  it("a signed-in member reads the version (the 401 above is the session check)", async () => {
    expect((await call(PARENT)).status).toBe(200);
  });
});
