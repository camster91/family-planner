import {
  PRICE_LIST,
  STARTER_TEMPLATES,
  earningWeekStartKey,
  formatCents,
  isListPrice,
  isValidSplit,
  suggestedSplit,
} from "@/lib/paid-jobs";

describe("paid jobs shared rules", () => {
  it("has one shared price list: quick 25¢, regular 50¢, big $1", () => {
    expect(PRICE_LIST).toEqual({ quick: 25, regular: 50, big: 100 });
    expect([25, 50, 100].every(isListPrice)).toBe(true);
    expect([0, 10, 40, 75, 200, 25.5, "25"].some(isListPrice)).toBe(false);
  });

  it("ships the two starter sets with the agreed jobs and prices", () => {
    const priced = (id: "younger" | "older") =>
      STARTER_TEMPLATES[id].jobs.map((job) => [job.title, PRICE_LIST[job.size]]);
    expect(priced("younger")).toEqual([
      ["Sort laundry bin", 25],
      ["Match socks", 25],
      ["Line up shoes", 25],
      ["Feed the cat", 25],
      ["Dusting-mitt a room", 50],
      ["Wipe baseboards", 50],
    ]);
    expect(priced("older")).toEqual([
      ["Fold and put away laundry", 100],
      ["Vacuum living room", 100],
      ["Bathroom sink and mirror", 50],
      ["Empty small bathroom garbages", 50],
      ["Unload kid-safe dishwasher items", 50],
      ["Entryway tidy", 50],
    ]);
  });

  it("accepts only whole-cent splits that add up to the total", () => {
    expect(isValidSplit(150, { spend_cents: 70, save_cents: 60, share_cents: 20 })).toBe(true);
    expect(isValidSplit(150, { spend_cents: 150, save_cents: 0, share_cents: 0 })).toBe(true);
    expect(isValidSplit(150, { spend_cents: 70, save_cents: 60, share_cents: 10 })).toBe(false);
    expect(isValidSplit(150, { spend_cents: 160, save_cents: -10, share_cents: 0 })).toBe(false);
    expect(isValidSplit(150, { spend_cents: 74.5, save_cents: 75.5, share_cents: 0 })).toBe(false);
    expect(isValidSplit(0, { spend_cents: 0, save_cents: 0, share_cents: 0 })).toBe(false);
    for (const total of [25, 50, 75, 100, 125, 350, 1000]) {
      const split = suggestedSplit(total);
      expect(isValidSplit(total, split)).toBe(true);
    }
  });

  it("starts the earning week the day after payday", () => {
    // 2026-12-20 is a Sunday.
    expect(earningWeekStartKey("2026-12-20", 0)).toBe("2026-12-14"); // Sunday payday: Mon..Sun
    expect(earningWeekStartKey("2026-12-21", 0)).toBe("2026-12-21"); // Monday starts a new week
    expect(earningWeekStartKey("2026-12-20", 5)).toBe("2026-12-19"); // Friday payday: Sat..Fri
    expect(earningWeekStartKey("2026-12-18", 5)).toBe("2026-12-12");
  });

  it("writes small amounts the way a kid reads them", () => {
    expect(formatCents(25, "en")).toBe("25¢");
    expect(formatCents(100, "en")).toBe("$1.00");
    expect(formatCents(0, "en")).toBe("$0.00");
  });
});
