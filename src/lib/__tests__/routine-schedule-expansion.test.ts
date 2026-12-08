/** Authored for the later consolidated QA pass; no runtime/provider fixtures. */
import { routineExpansionDays } from "../routine-schedule-expansion";
import { routineStepSeriesConfig } from "../routine-schedule";
const definition = () =>
  routineStepSeriesConfig.parse({
    protocol: "herewoven.routine-step-series.v1",
    stack_id: null,
    state: "active",
    effective_on: "2026-10-21",
    anchor: "After breakfast",
    schedule: {
      frequency: "weekly",
      starts_on: "2026-10-20",
      weekly_days: [1, 3],
      monthly_day: null,
    },
    content: {
      title: "New future title",
      description: null,
      subject: {
        kind: "account",
        user_id: "fixture-parent",
        member_id: "fixture-member",
      },
      points: 5,
      difficulty: "easy",
      icon: null,
      duration_minutes: 10,
    },
  });
describe("scheduled routine expansion window", () => {
  it("bounds selected weekdays, skips missed days and preserves monthly anchors", () => {
    expect(routineExpansionDays(definition(), "2026-10-20")).toEqual([
      "2026-10-21",
      "2026-10-26",
      "2026-10-28",
      "2026-11-02",
      "2026-11-04",
      "2026-11-09",
      "2026-11-11",
      "2026-11-16",
    ]);
    const monthly = {
      ...definition(),
      effective_on: "2027-01-31",
      schedule: {
        frequency: "monthly" as const,
        starts_on: "2027-01-31",
        weekly_days: [],
        monthly_day: 31,
      },
    };
    expect(routineExpansionDays(monthly, "2027-02-01")).toEqual([
      "2027-02-28",
      "2027-03-31",
      "2027-04-30",
    ]);
    const once = {
      ...definition(),
      schedule: {
        frequency: "once" as const,
        starts_on: "2026-10-20",
        weekly_days: [],
        monthly_day: null,
      },
    };
    expect(routineExpansionDays(once, "2026-10-20")).toEqual(["2026-10-21"]);
    expect(routineExpansionDays(once, "2026-10-22")).toEqual([]);
  });
});
