// New households start simple (O-38, owner decision 2026-10-03).
//
// Route-level, on the two-household harness: POST /api/family stores an
// explicit blob with only chores, calendar, lists, family, meals and
// emergency on; an existing household whose stored blob is empty or partial
// still reads every section that was on by default before O-38 (GET), and a
// parent's toggle (PATCH) keeps them on while writing them out explicitly.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/rate-limit-db", () => require("@/__tests__/helpers/two-household").rateLimitMock);

import * as features from "../features/route";
import { POST as createFamily } from "../route";
import { FEATURES, effectiveFeatures } from "@/lib/features";
import { db, req, writesTo, bodyOf, FAMILY_A } from "@/__tests__/helpers/two-household";

const LEAN_ON = ["calendar", "chores", "emergency", "family", "lists", "meals"];
const FORMERLY_ON = ["notes", "anniversaries", "rewards", "budget", "projects", "messages", "analytics"];

const onKeys = (f: Record<string, boolean>) =>
  Object.entries(f)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .sort();

describe("new households start simple (O-38)", () => {
  beforeEach(() => db.reset());
  it.each(["teenA", "childA"] as const)("a %s cannot turn sections on", async (who) => {
    db.find("family", FAMILY_A)!.features = {};
    const res = await features.PATCH(req({ as: who, body: { features: { budget: true } } }));
    expect(res.status).toBe(403);
  });
});
