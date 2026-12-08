/** Authored/unrun. Fake transactions assert decisions, never PG isolation/rollback. */
import { updatePersonEvent } from "../person-event-update";
import { updateEventSchema } from "../validations";
const actor = { userId: "parent-a", familyId: "family-a", tokenVersion: 0 };
function setup() {
  const tx = {
    $queryRaw: jest.fn(async () => []),
    user: { findUnique: jest.fn(async () => ({ family_id: "family-a", role: "parent", token_version: 0 })) },
    family: { findUnique: jest.fn(async () => ({ id: "family-a" })) },
    event: {
      findFirst: jest.fn(async () => ({ start_time: new Date("2026-10-24T17:00:00Z"), end_time: new Date("2026-10-24T18:00:00Z"),
        recurrence: "FREQ=BAD", source_subscription_id: null as string | null })),
      update: jest.fn(async () => ({ id: "event-a" })),
    },
  };
  const db = { $transaction: async (work: (transaction: typeof tx) => Promise<unknown>) => work(tx) };
  const run = (input: unknown) => updatePersonEvent(actor, updateEventSchema.parse(input));
  return { tx, run };
}

it("does not accept a removal proof as permission to replace a schedule", () => {
  expect(updateEventSchema.safeParse({ eventId: "event-a", recurrence: "FREQ=DAILY", expected_recurrence: "FREQ=WEEKLY" }).success).toBe(false);
});
