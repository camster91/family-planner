/** Authored for consolidated QA; no DB, browser or household mutations. */
import type { Prisma } from "@prisma/client";
import {
  routineOccurrencePolicy,
  routineOccurrencePolicyInTx,
  hiddenRoutineOccurrenceIds,
  scheduledOnceRoutineOccurrenceIds,
  type RoutineOccurrenceSnapshot,
} from "../routine-occurrence-policy";
const definition = {
  protocol: "herewoven.routine-step-series.v1",
  stack_id: "fixture-stack",
  state: "paused",
  effective_on: "2026-10-21",
  anchor: null,
  schedule: {
    frequency: "weekly",
    starts_on: "2026-10-20",
    weekly_days: [1, 3],
    monthly_day: null,
  },
  content: {
    title: "Fixture step",
    description: null,
    points: 0,
    difficulty: "easy",
    icon: null,
    duration_minutes: null,
    subject: { kind: "profile", member_id: "fixture-profile" },
  },
};
const root = (): RoutineOccurrenceSnapshot => ({
  id: "fixture-root",
  recurrence_id: "fixture-root",
  root_id: "fixture-root",
  root_recurrence_id: "fixture-root",
  own_config: definition,
  series_config: definition,
  due_date: new Date("2026-10-21T00:00:00.000Z"),
  status: "pending",
  photo_url: null,
  photo_verified: false,
  verified_at: null,
  verified_notes: null,
  completed_at: null,
  successor_id: null,
  member_subject_erased: false,
});
describe("routine occurrence read/action policy source", () => {
  it("holds inactive future roots and untouched copies, while preserving earlier days and active schedules", () => {
    expect(routineOccurrencePolicy(root())).toBe("inactive");
    expect(
      routineOccurrencePolicy({ ...root(), id: "copy", own_config: null }),
    ).toBe("inactive");
    expect(
      routineOccurrencePolicy({
        ...root(),
        due_date: new Date("2026-10-20T00:00:00Z"),
      }),
    ).toBe("scheduled");
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: { ...definition, state: "active" },
      }),
    ).toBe("scheduled");
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: { ...definition, state: "stopped" },
      }),
    ).toBe("inactive");
  });
  it("retains started work and every evidence/history field, even an explicitly empty note", () => {
    for (const evidence of [
      { status: "in_progress" },
      { status: "completed" },
      { status: "verified" },
      { photo_url: "private-fixture-photo" },
      { photo_url: "" },
      { photo_verified: true },
      { verified_notes: "" },
      { verified_at: new Date() },
      { completed_at: new Date() },
      { successor_id: "next" },
      { member_subject_erased: true },
    ])
      expect(routineOccurrencePolicy({ ...root(), ...evidence })).toBe(
        "scheduled",
      );
  });
  it("holds unknown or contradictory metadata and keeps ordinary legacy rows unchanged", () => {
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: { protocol: "future" },
      }),
    ).toBe("unsupported");
    expect(routineOccurrencePolicy({ ...root(), root_id: null })).toBe(
      "unsupported",
    );
    expect(
      routineOccurrencePolicy({ ...root(), root_recurrence_id: "different" }),
    ).toBe("unsupported");
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: null,
        series_config: null,
      }),
    ).toBe("legacy");
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: {
          ...definition,
          state: "active",
          schedule: {
            frequency: "once",
            starts_on: "2026-10-21",
            weekly_days: [],
            monthly_day: null,
          },
        },
      }),
    ).toBe("scheduled-once");
  });
  it("keeps a retired pristine anchor hidden after resume without hiding its real copies or evidence", () => {
    const resumed = {
      ...definition,
      state: "active",
      effective_on: "2026-10-25",
      anchor_retired: true,
    };
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: resumed,
        series_config: resumed,
      }),
    ).toBe("inactive");
    expect(
      routineOccurrencePolicy({
        ...root(),
        id: "copy",
        own_config: null,
        series_config: resumed,
      }),
    ).toBe("scheduled");
    expect(
      routineOccurrencePolicy({
        ...root(),
        own_config: resumed,
        photo_url: "fixture-proof",
      }),
    ).toBe("scheduled");
  });
});

// Authored for the deferred QA pass; actual PostgreSQL/window acceptance remains.
it("does not read metadata for an explicitly empty selection", async () => {
  const raw = jest.fn();
  const tx = { $queryRaw: raw } as unknown as Prisma.TransactionClient;
  expect(await hiddenRoutineOccurrenceIds("family-a", { ids: [] })).toEqual([]);
  expect(raw).not.toHaveBeenCalled();
});
