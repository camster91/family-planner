// Two-household isolation for /api/emergency-contacts (#102) on D1. Read
// access for kids is deliberate (src/lib/kid-access.ts): a child home alone
// must be able to find contacts and medical details.
//
// Real routes, real signed sessions and real migrations: an unauthenticated
// call on every handler is refused and leaves every table unchanged.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as contacts from "../route";
import * as contact from "../[id]/route";

const FAM = "ecd1-family";
const PARENT = "ecd1-parent";
const CONTACT = "ecd1-contact";
const FAM2 = "ecd1-family-2";
const OTHER = "ecd1-other";
const newContact = { person_name: "Gran", relationship: "parent" };

describe("emergency contacts — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { emergency: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.insert("EmergencyContact", { id: CONTACT, family_id: FAM, person_name: "Grandpa", relationship: "parent" });
    d1.seed.household({ id: FAM2, features: { emergency: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("EmergencyContact", { id: "ecd1-contact-2", family_id: FAM2, person_name: "FOREIGN aunt", relationship: "sibling" });
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    expect((await contacts.GET(routeRequest("/api/emergency-contacts"))).status).toBe(401);
    expect((await contacts.POST(routeRequest("/api/emergency-contacts", { body: newContact }))).status).toBe(401);
    expect((await contact.PATCH(routeRequest(`/api/emergency-contacts/${CONTACT}`, { method: "PATCH", body: { notes: "x" } }), params({ id: CONTACT }))).status).toBe(401);
    expect((await contact.DELETE(routeRequest(`/api/emergency-contacts/${CONTACT}`, { method: "DELETE" }), params({ id: CONTACT }))).status).toBe(401);
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("the same handlers answer a signed-in parent (the 401s above are auth, not a broken route)", async () => {
    const res = await contacts.GET(routeRequest("/api/emergency-contacts", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Grandpa");
    expect(text).not.toContain("FOREIGN");
  });
});
