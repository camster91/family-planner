/** Authored/unrun discovery projection cases; SQL isolation still needs the
 * consolidated disposable PostgreSQL pass. These mocks are not DB evidence. */
import { readPreparationBacklinks } from "../discovery";
import { eventPreparationReady } from "../owner";
import { eventPreparationStorageAvailable } from "../storage";
import { defaultFeatures } from "@/lib/features";
jest.mock("../owner", () => ({ eventPreparationReady: jest.fn(() => true) }));
jest.mock("../storage", () => ({
  eventPreparationStorageAvailable: jest.fn(async () => true),
}));
const input = {
  userId: "parent-a",
  familyId: "family-a",
  role: "parent",
  choreIds: ["task-a"],
};
function fixture(rows: unknown[] = []) {
  return { $queryRaw: jest.fn().mockResolvedValue(rows) };
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(eventPreparationReady).mockReturnValue(true);
  jest.mocked(eventPreparationStorageAvailable).mockResolvedValue(true);
});
it.each(["child", "teen", "device"])(
  "does not probe private metadata for %s",
  async (role) => {
    const db = fixture();
    expect(await readPreparationBacklinks({ ...input, role })).toEqual({});
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(eventPreparationStorageAvailable).not.toHaveBeenCalled();
  },
);
// Child/teen readers never inherit the parent's full relationship projection.
it("does not treat parent or paired-device context as a child account", async () => {
  const db = fixture();
  const { readOwnPreparationContext } = await import("../discovery");
  expect(await readOwnPreparationContext(input)).toEqual({});
  expect(
    await readOwnPreparationContext({ ...input, role: "device" }),
  ).toEqual({});
  expect(db.$queryRaw).not.toHaveBeenCalled();
});
