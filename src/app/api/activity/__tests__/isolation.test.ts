// Two-household isolation for GET /api/activity (#102).

jest.mock(
  "next/server",
  () => require("@/__tests__/helpers/two-household").nextServerMock,
);
jest.mock(
  "next/headers",
  () => require("@/__tests__/helpers/two-household").nextHeadersMock,
);
jest.mock(
  "@/lib/session",
  () => require("@/__tests__/helpers/two-household").sessionMock,
);
jest.mock("@/lib/feature-gate-server", () => ({
  featureGate: async () => null,
}));

import { GET } from "../route";
import {
  db,
  req,
  expectNoForeignData,
  FAMILY_A,
} from "@/__tests__/helpers/two-household";

describe("activity — two households", () => {
  beforeEach(() => db.reset());

  it("returns 401 without a session", async () => {
    expect((await GET(req())).status).toBe(401);
  });
});
// Authored only: opt-in paging retains the legacy member DTO/privacy policy.
describe("activity opt-in stable continuation", () => {
  beforeEach(() => {
    db.reset();
    db.rows("activity").splice(0);
    for (const id of ["a", "b", "c", "d", "e"]) db.rows("activity").push({
      id: `tie-${id}`, family_id: FAMILY_A, user_id: "parent-a", type: "event_created",
      title: "Fixture activity", description: null, metadata: null,
      created_at: new Date("2026-10-25T12:00:00.000Z"),
    });
    db.rows("activity").push({ id: "foreign-tie", family_id: "family-B", user_id: "parent-b",
      type: "event_created", title: "Foreign fixture", description: null, metadata: null,
      created_at: new Date("2026-10-25T12:00:00.000Z") });
  });
});
