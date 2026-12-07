// First run, "three chores": who can take a chore, the turn-taking default,
// and the exact create body for login members and name-only profiles.
import {
  choreOutcome,
  readStoredChoreRows,
  chorePeople,
  defaultAssignee,
  firstChoreBody,
  isCreatedChore,
  localDay,
} from "../first-chores";
import { readOnboardingStep, onboardingStepPath } from "../onboarding-steps";
import { createChoreSchema } from "@/lib/validations";
import { profileChoreCreateSchema } from "@/lib/profile-chore-create-contract";

const MEMBERS = [
  { id: "parent-1", name: "Avery", role: "parent" },
  { id: "teen-1", name: "Jordan", role: "teen" },
];
const PROFILES = [
  { id: "kid-1", name: "Casey", role: "child", archived_at: null },
  { id: "kid-2", name: "Riley", role: "child", archived_at: null },
  { id: "kid-old", name: "Gone", role: "child", archived_at: "2026-01-01T00:00:00.000Z" },
];
const FULL = { chores: true, recurrence: true };

describe("chorePeople", () => {
  it("lists children first, then teens, then parents, and skips archived profiles", () => {
    expect(chorePeople(MEMBERS, PROFILES, FULL).map((p) => p.key)).toEqual([
      "p:kid-1",
      "p:kid-2",
      "u:teen-1",
      "u:parent-1",
    ]);
  });

  it("leaves profiles out when the server does not take profile chores", () => {
    expect(chorePeople(MEMBERS, PROFILES, { chores: false, recurrence: false }).map((p) => p.key)).toEqual([
      "u:teen-1",
      "u:parent-1",
    ]);
  });

  it("ignores malformed members", () => {
    expect(chorePeople([{ id: "", name: "x", role: "child" }, { id: "a", name: "A", role: "boss" }, null], [], FULL)).toEqual([]);
    expect(chorePeople(undefined, [], FULL)).toEqual([]);
  });
});

describe("defaultAssignee", () => {
  it("takes turns across children and teens", () => {
    const people = chorePeople(MEMBERS, PROFILES, FULL);
    expect([0, 1, 2, 3].map((i) => defaultAssignee(people, i))).toEqual([
      "p:kid-1",
      "p:kid-2",
      "u:teen-1",
      "p:kid-1",
    ]);
  });

  it("gives everything to the parent before any child is added", () => {
    const people = chorePeople([MEMBERS[0]], [], FULL);
    expect(defaultAssignee(people, 2)).toBe("u:parent-1");
    expect(defaultAssignee([], 0)).toBe("");
  });
});

describe("firstChoreBody", () => {
  const people = chorePeople(MEMBERS, PROFILES, FULL);
  const teen = people.find((p) => p.key === "u:teen-1");
  const kid = people.find((p) => p.key === "p:kid-1");

  it("is a daily chore from today for a login member, accepted by the create schema", () => {
    const body = firstChoreBody("  Make your bed ", teen, FULL, "2026-12-06");
    expect(body).toEqual({
      title: "Make your bed",
      description: null,
      points: 10,
      due_date: "2026-12-06",
      difficulty: "easy",
      photo_url: null,
      assigned_to: "teen-1",
      frequency: "daily",
    });
    expect(createChoreSchema.safeParse(body).success).toBe(true);
  });

  it("uses the profile protocol for a name-only child, accepted by the strict profile schema", () => {
    const body = firstChoreBody("Set the table", kid, FULL, "2026-12-06");
    expect(body).toMatchObject({ protocol: 2, selection: { memberId: "kid-1" }, frequency: "daily", weekly_days: [] });
    expect(body).not.toHaveProperty("assigned_to");
    expect(profileChoreCreateSchema.safeParse(body).success).toBe(true);
  });

  it("makes a profile chore one-off when the server takes no repeating profile chores", () => {
    expect(firstChoreBody("Feed the pet", kid, { chores: true, recurrence: false }, "2026-12-06")).toMatchObject({
      frequency: "once",
    });
  });

  it("is null without a title or a known person", () => {
    expect(firstChoreBody("   ", teen, FULL, "2026-12-06")).toBeNull();
    expect(firstChoreBody("Dishes", undefined, FULL, "2026-12-06")).toBeNull();
  });
});

describe("helpers", () => {
  it("formats the local day", () => {
    expect(localDay(new Date(2026, 0, 5, 23, 30))).toBe("2026-01-05");
  });

  it("recognises a created chore", () => {
    expect(isCreatedChore({ chore: { id: "c1" } })).toBe(true);
    expect(isCreatedChore({ chore: { id: "" } })).toBe(false);
    expect(isCreatedChore({ error: "no" })).toBe(false);
    expect(isCreatedChore(null)).toBe(false);
  });

  it("maps steps to and from the welcome address", () => {
    expect(onboardingStepPath(1)).toBe("/dashboard");
    expect(onboardingStepPath(3)).toBe("/dashboard/welcome?step=chores");
    expect(readOnboardingStep("calendar")).toBe(4);
    expect(readOnboardingStep(["chores"])).toBe(3);
    expect(readOnboardingStep("nonsense")).toBe(2);
    expect(readOnboardingStep(undefined)).toBe(2);
  });
});

describe("choreOutcome", () => {
  it("counts only a refused request as not made", () => {
    expect(choreOutcome(200, { chore: { id: "c1" } })).toBe("added");
    expect(choreOutcome(400, { error: "Invalid" })).toBe("failed");
    expect(choreOutcome(404, null)).toBe("failed");
    expect(choreOutcome(null, null)).toBe("uncertain");
    expect(choreOutcome(200, { odd: true })).toBe("uncertain");
    for (const status of [408, 409, 429, 500, 503]) expect(choreOutcome(status, null)).toBe("uncertain");
  });
});

describe("readStoredChoreRows", () => {
  const key = "123e4567-e89b-42d3-a456-426614174000";
  it("restores rows, and a row that was mid-save as unconfirmed", () => {
    const raw = JSON.stringify([
      { title: "Make your bed", who: "p:kid-1", status: "added", key },
      { title: "Set the table", who: "p:kid-2", status: "saving", key },
    ]);
    expect(readStoredChoreRows(raw)?.map((r) => r.status)).toEqual(["added", "uncertain"]);
  });

  it("ignores anything malformed", () => {
    expect(readStoredChoreRows(null)).toBeNull();
    expect(readStoredChoreRows("not json")).toBeNull();
    expect(readStoredChoreRows("[]")).toBeNull();
    expect(readStoredChoreRows(JSON.stringify([{ title: "x", who: "u:a", status: "added", key: "short" }]))).toBeNull();
    expect(readStoredChoreRows(JSON.stringify([{ title: "x", who: "u:a", status: "weird", key }]))).toBeNull();
  });
});
