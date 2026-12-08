// Authored UNRUN: scoped projection/holds only, not PostgreSQL/privacy proof.
jest.mock("@/lib/household-lock", () => ({ lockUser: jest.fn(), lockHousehold: jest.fn() }));
jest.mock("@/lib/features", () => ({ normalizeFeatures: (x: unknown) => x, isFeatureEnabled: (x: Record<string, boolean>) => x?.chores === true }));
jest.mock("@/lib/routine-occurrence-policy", () => ({ hiddenRoutineOccurrenceIds: jest.fn(async () => []) }));
import { readChoreNotificationFocus } from "../chore-notification-focus";
import { hiddenRoutineOccurrenceIds } from "../routine-occurrence-policy";
const owner = { userId: "fixture-parent", familyId: "fixture-family", role: "parent", tokenVersion: 2 };
const row = { id: "fixture-chore", title: "Fixture task", description: "Private instructions", due_date: new Date("2026-10-25T00:00:00.000Z"), status: "pending", assigned_to: owner.userId, assigned_member_id: null, member_subject_erased: false, assignee: { id: owner.userId, name: "Fixture parent", family_id: owner.familyId }, assigneeMember: null };
function setup(role = owner.role) {
  const tx = { $queryRaw: jest.fn().mockResolvedValueOnce([{ family_id: owner.familyId, role, token_version: 2 }]).mockResolvedValueOnce([{ features: { chores: true } }]).mockResolvedValueOnce([{ id: row.id }]),
    chore: { findFirst: jest.fn(async () => row) } };
  return { tx, db: { $transaction: jest.fn(async (work: (x: any) => unknown) => work(tx)) } };
}
beforeEach(() => jest.mocked(hiddenRoutineOccurrenceIds).mockResolvedValue([]));
