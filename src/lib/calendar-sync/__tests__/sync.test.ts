// Two-way sync (#264): the pull cursor helpers, which need no database. The
// engine's pull/push/conflict/isolation cases run against D1 in
// src/lib/cloudflare/__tests__/calendar-two-way-sync.d1.test.ts.

import {
  CURSOR_MAX_AGE_MS,
  cursorIssuedAt,
  packCursor,
  usableCursor,
} from "../sync";

const NOW = new Date();

describe("pull", () => {
  it("cursor helpers: old-format, future and expired cursors force a full listing", () => {
    expect(usableCursor(null, NOW)).toBeNull();
    expect(usableCursor("legacy-token", NOW)).toBeNull();
    expect(usableCursor(packCursor("tok.with.dots", NOW), NOW)).toBe("tok.with.dots");
    expect(usableCursor(packCursor("t", NOW), new Date(NOW.getTime() + CURSOR_MAX_AGE_MS + 1))).toBeNull();
    expect(usableCursor(packCursor("t", new Date(NOW.getTime() + 60000)), NOW)).toBeNull();
    expect(packCursor(null, NOW)).toBeNull();
    expect(cursorIssuedAt(packCursor("t", NOW))).toEqual(NOW);
    expect(cursorIssuedAt("legacy-token")).toBeNull();
  });
});
