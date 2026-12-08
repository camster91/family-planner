/** Authored/unrun: additive scope-bound notes positions. */
import { parseNotePaging, encodeNoteCursor } from "../note-paging";
const row = { id: "fixture-note-a", created_at: new Date("2026-10-24T12:00:00Z") };
const cursor = encodeNoteCursor("family-a", row);
it("refuses a different household or noncanonical base64 encoding", () => {
  expect(parseNotePaging(new URLSearchParams({ limit: "24", cursor }), "family-b").ok).toBe(false);
  expect(parseNotePaging(new URLSearchParams({ limit: "24", cursor: cursor + "=" }), "family-a").ok).toBe(false);
});
it.each(["limit=0", "limit=101", "limit=1.5", "limit=2&limit=3", "cursor=bad", "limit=2&cursor=x&cursor=y", "limit=2&cursor="])(
  "refuses malformed or ambiguous notes paging: %s", query => {
    expect(parseNotePaging(new URLSearchParams(query), "family-a").ok).toBe(false);
  },
);
