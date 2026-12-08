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
