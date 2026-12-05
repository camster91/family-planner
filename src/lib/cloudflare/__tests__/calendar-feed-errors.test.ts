// D1 ICS feed errors: a feed that runs out of room on a recurring event's
// RRULE line is "too large", not "invalid rule"; only an unreadable rule is
// "invalid". The rule formatter is faked so the budget runs out on that line.
jest.mock("@/lib/calendar-feed-rule", () => ({ calendarFeedRule: jest.fn() }));

import { calendarFeedRule } from "@/lib/calendar-feed-rule";
import {
  buildD1CalendarFeed,
  D1_CALENDAR_FEED_MAX_BYTES,
  D1CalendarFeedInvalidRule,
  D1CalendarFeedTooLarge,
} from "../calendar-feed";
import type { D1Store } from "../database";

const NOW = new Date("2026-12-05T12:00:00Z");
const rule = calendarFeedRule as jest.MockedFunction<typeof calendarFeedRule>;

function fakeDb(): D1Store {
  const event = {
    id: "series-1",
    title: "Swim",
    description: null,
    location: null,
    start_time: NOW.getTime(),
    end_time: NOW.getTime() + 3_600_000,
    created_at: NOW.getTime(),
    recurrence: '{"freq":"weekly"}',
    all_day: 0,
  };
  const statement = {
    bind: () => statement,
    first: async () => ({ id: "fam-1", name: "Family" }),
    all: async () => ({ results: [event] }),
  };
  const db = { withSession: () => db, prepare: () => statement };
  return db as unknown as D1Store;
}

describe("buildD1CalendarFeed errors", () => {
  it("says too large when the byte budget runs out on the RRULE line", async () => {
    rule.mockReturnValue(`FREQ=WEEKLY;X-PAD=${"a".repeat(D1_CALENDAR_FEED_MAX_BYTES)}`);
    await expect(buildD1CalendarFeed("token", NOW, fakeDb())).rejects.toBeInstanceOf(
      D1CalendarFeedTooLarge,
    );
  });

  it("says invalid rule only when the rule cannot be read", async () => {
    rule.mockImplementation(() => {
      throw new Error("unsupported");
    });
    await expect(buildD1CalendarFeed("token", NOW, fakeDb())).rejects.toBeInstanceOf(
      D1CalendarFeedInvalidRule,
    );
  });

  it("exports a readable rule", async () => {
    rule.mockReturnValue("FREQ=WEEKLY");
    const feed = await buildD1CalendarFeed("token", NOW, fakeDb());
    expect(feed.kind).toBe("ok");
    expect(feed.kind === "ok" && feed.ics).toContain("RRULE:FREQ=WEEKLY");
  });
});
