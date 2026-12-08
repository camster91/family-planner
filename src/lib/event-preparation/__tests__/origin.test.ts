/** Authored/unrun. Mocked scoped rows do not prove PostgreSQL isolation. */
import {
  preparationCopyFactId
} from "../origin";
import {
  preparationRoutineOrigin,
  preparationOriginHref,
} from "../origin-contract";
import { eventPreparationReady } from "../owner";
import { eventPreparationStorageAvailable } from "../storage";
import { defaultFeatures } from "@/lib/features";
jest.mock("../owner", () => ({ eventPreparationReady: jest.fn(() => true) }));
jest.mock("../storage", () => ({
  eventPreparationStorageAvailable: jest.fn(async () => true),
}));
const now = new Date("2026-10-22T12:00:00Z");
const input = {
  userId: "parent-a",
  familyId: "family-a",
  role: "parent",
  tokenVersion: 7,
  choreIds: ["copy-a"],
};
const origin = {
  stackId: "stack-a",
  sourceChoreId: "source-a",
  occurrenceDay: "2026-10-20",
};
const fact = {
  timeline: 1,
  actorKind: "person",
  target: { kind: "chore", id: "copy-a" },
  routineCopy: origin,
};
const features = defaultFeatures();
function fixture(
  metadata: unknown = fact,
  source: unknown[] = [
    {
      chore_id: "copy-a",
      stack_id: "stack-a",
      source_id: "source-a",
      label: "Current routine",
    },
  ],
  renewed: unknown[] = [{ features }],
) {
  return {
    $queryRaw: jest
      .fn()
      .mockResolvedValueOnce([
        {
          chore_id: "copy-a",
          metadata: JSON.stringify(metadata),
          copied_at: now,
          features,
        },
      ])
      .mockResolvedValueOnce(source)
      .mockResolvedValueOnce(renewed),
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(eventPreparationReady).mockReturnValue(true);
  jest.mocked(eventPreparationStorageAvailable).mockResolvedValue(true);
});
it("rejects unavailable DTOs carrying historical source content or references", () => {
  expect(
    preparationRoutineOrigin.safeParse({
      state: "unavailable",
      copiedAt: now.toISOString(),
      ...origin,
      label: "Old private name",
    }).success,
  ).toBe(false);
});
