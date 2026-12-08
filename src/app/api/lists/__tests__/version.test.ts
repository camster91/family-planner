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
  featureGate: jest.fn(async () => null),
}));
jest.mock("@/lib/rate-limit-db", () => ({
  checkRateLimit: jest.fn(async () => ({
    allowed: true,
    retryAfterMs: 0,
    remaining: 99,
  })),
}));
import { GET } from "../[id]/version/route";
import { db, req, type UserKey } from "@/__tests__/helpers/two-household";
import { listVersion } from "@/lib/list-version";
import { featureGate } from "@/lib/feature-gate-server";
import { checkRateLimit } from "@/lib/rate-limit-db";
import { NextResponse } from "next/server";
const call = (as: UserKey | null, id = "list-a") =>
  GET(req({ as }), { params: Promise.resolve({ id }) });
beforeEach(() => {
  db.reset();
  jest.mocked(featureGate).mockResolvedValue(null);
  jest.mocked(checkRateLimit).mockClear();
  jest
    .mocked(checkRateLimit)
    .mockResolvedValue({ allowed: true, remaining: 99, retryAfterMs: 0 });
});
it("requires a person session before any version read or rate-limit operation", async () => {
  expect((await call(null)).status).toBe(401);
  expect(checkRateLimit).not.toHaveBeenCalled();
});
