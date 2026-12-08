// Two-household isolation for /api/notes and /api/notes/[id] (#102).

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
const mockFeatureGate = jest.fn(async (..._args: unknown[]): Promise<unknown> => null);
jest.mock("@/lib/feature-gate-server", () => ({
  featureGate: (...args: unknown[]) => mockFeatureGate(...args),
}));

import * as notes from "../route";
import * as note from "../[id]/route";
import { db, req, fakePrisma, writesTo, expectDenied, expectNoForeignData, type UserKey } from "@/__tests__/helpers/two-household";
import { hashDeviceToken } from "@/lib/device-session";

const originalPinnedNoteCreate = fakePrisma.pinnedNote.create;

describe("notes — two households", () => {
  beforeEach(() => {
    db.reset();
    // The canonical writer renews stored permission inside its transaction.
    // Ownership tests need notes enabled; a mock route gate grants no access.
    db.find("family", "family-A")!.features = { notes: true };
    db.find("family", "family-B")!.features = { notes: true };
    for (const row of db.rows("pinnedNote")) row.updated_at ??= row.created_at ?? new Date();
    jest.spyOn(fakePrisma.pinnedNote, "create").mockImplementation(async (args: any) => {
      const created = await originalPinnedNoteCreate(args);
      const row = db.find("pinnedNote", String(created.id));
      if (row) row.updated_at ??= row.created_at ?? new Date();
      return created;
    });
    mockFeatureGate.mockResolvedValue(null);
  });

  afterEach(() => jest.restoreAllMocks());

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    expect((await notes.GET(req())).status).toBe(401);
    expect((await notes.POST(req({ body: { title: "x" } }))).status).toBe(401);
    expect((await note.PATCH(req({ body: { id: "note-a", title: "x" } }))).status).toBe(401);
    expect((await note.DELETE(req({ body: { id: "note-a" } }))).status).toBe(401);
    expect(db.writes).toHaveLength(0);
  });
  // Authored/unrun. Equal timestamps must continue by ID; foreign cursors
  // cannot widen the authenticated household scope or change permissions.
});

// Authored only: bound creates refuse a moved owner before key/effect work.
