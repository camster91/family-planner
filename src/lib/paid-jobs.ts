/**
 * Kids' paid jobs: the one shared price list and the starter job templates.
 * Safe for client and server. Money is always whole cents CAD.
 *
 * - Family jobs are unpaid and expected (every chore that is not `paid`).
 * - Paid jobs are posted to a kid with a price from PRICE_LIST. The same job
 *   pays the same for every kid. There are no weekly caps of any kind.
 * - A paid job earns money only once a parent approves it (chore `verified`).
 */

export const PAID_JOB_CURRENCY = "CAD";

export const JOB_SIZES = ["quick", "regular", "big"] as const;
export type JobSize = (typeof JOB_SIZES)[number];

/** One shared price list for every kid, in cents. */
export const PRICE_LIST: Record<JobSize, number> = {
  quick: 25,
  regular: 50,
  big: 100,
};

/** Chore difficulty that matches each size (keeps the chores page meaningful). */
export const SIZE_DIFFICULTY: Record<JobSize, "easy" | "medium" | "hard"> = {
  quick: "easy",
  regular: "medium",
  big: "hard",
};

export const ALLOWED_PRICES: readonly number[] = JOB_SIZES.map((size) => PRICE_LIST[size]);

export function isListPrice(cents: unknown): cents is number {
  return typeof cents === "number" && ALLOWED_PRICES.includes(cents);
}

export function sizeForPrice(cents: number): JobSize | null {
  return JOB_SIZES.find((size) => PRICE_LIST[size] === cents) ?? null;
}

export type StarterTemplateId = "younger" | "older";
export type StarterJob = { title: string; size: JobSize };

/**
 * Starter sets by age band. A parent applies one to a kid; every job it adds
 * is an ordinary paid job afterwards (rename, reprice or remove it freely).
 * No real child's name is ever part of product code.
 */
export const STARTER_TEMPLATES: Record<StarterTemplateId, { ageLabel: string; jobs: readonly StarterJob[] }> = {
  younger: {
    ageLabel: "about 4",
    jobs: [
      { title: "Sort laundry bin", size: "quick" },
      { title: "Match socks", size: "quick" },
      { title: "Line up shoes", size: "quick" },
      { title: "Feed the cat", size: "quick" },
      { title: "Dusting-mitt a room", size: "regular" },
      { title: "Wipe baseboards", size: "regular" },
    ],
  },
  older: {
    ageLabel: "about 7",
    jobs: [
      { title: "Fold and put away laundry", size: "big" },
      { title: "Vacuum living room", size: "big" },
      { title: "Bathroom sink and mirror", size: "regular" },
      { title: "Empty small bathroom garbages", size: "regular" },
      { title: "Unload kid-safe dishwasher items", size: "regular" },
      { title: "Entryway tidy", size: "regular" },
    ],
  },
};

export const STARTER_TEMPLATE_IDS = Object.keys(STARTER_TEMPLATES) as StarterTemplateId[];

export const JARS = ["spend", "save", "share"] as const;
export type Jar = (typeof JARS)[number];
export type JarSplit = Record<`${Jar}_cents`, number>;

/** Whole, non-negative cents that add up exactly to a positive total. */
export function isValidSplit(total: number, split: JarSplit): boolean {
  const parts = [split.spend_cents, split.save_cents, split.share_cents];
  return (
    Number.isSafeInteger(total) &&
    total > 0 &&
    parts.every((part) => Number.isSafeInteger(part) && part >= 0) &&
    parts[0] + parts[1] + parts[2] === total
  );
}

/** A friendly starting split: half to Spend, the rest to Save, then Share. */
export function suggestedSplit(total: number): JarSplit {
  const share = Math.floor(total / 10 / 5) * 5; // about 10%, in nickels
  const spend = Math.floor((total - share) / 2);
  return { spend_cents: spend, save_cents: total - share - spend, share_cents: share };
}

export const WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export function isWeekday(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;
}

/**
 * First day key (YYYY-MM-DD) of the earning week that contains `todayKey`.
 * The week runs from the day after payday through payday, so with a Sunday
 * payday it is Monday to Sunday.
 */
export function earningWeekStartKey(todayKey: string, paydayWeekday: number): string {
  const [y, m, d] = todayKey.split("-").map(Number);
  const today = new Date(Date.UTC(y, m - 1, d));
  const firstDay = (paydayWeekday + 1) % 7;
  const back = (today.getUTCDay() - firstDay + 7) % 7;
  return new Date(today.getTime() - back * 86_400_000).toISOString().slice(0, 10);
}

/** "$1.00", "50¢": the plain way a kid reads small amounts of money. */
export function formatCents(cents: number, locale: string): string {
  if (cents > 0 && cents < 100) return locale.startsWith("es") ? `${cents} ¢` : `${cents}¢`;
  return new Intl.NumberFormat(locale === "es" ? "es-CA" : "en-CA", {
    style: "currency",
    currency: PAID_JOB_CURRENCY,
    minimumFractionDigits: 2,
  }).format(cents / 100);
}
