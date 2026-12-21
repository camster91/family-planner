/**
 * Kids' paid jobs, payday and jars on native D1 (allowance feature).
 *
 * A paid job is a Chore with kind='paid' and a price from the shared price
 * list. It earns only once a parent approves it through the existing chore
 * check (status 'verified'); "send back" is the existing reject/Undo, which
 * returns it to 'pending' and earns nothing. Unpaid earnings are approved
 * paid jobs with no payday_id. Recording a payday inserts one Payday row with
 * the jar split and stamps those jobs with its id, in one atomic batch.
 * Jar balances are sums over the kid's Payday rows. No caps of any kind.
 *
 * Authority matches the allowance ledger: a live session in this household
 * with the `allowance` feature on. Parents manage; a child or teen reads only
 * their own jobs, earnings and jars and cannot write anything here.
 */
import { randomUUID } from "node:crypto";
import type { EffectResult } from "@/lib/idempotency";
import { dayKeyFor, type LocalZone } from "@/lib/local-day-key";
import {
  STARTER_TEMPLATES,
  SIZE_DIFFICULTY,
  PRICE_LIST,
  isListPrice,
  isValidSplit,
  sizeForPrice,
  earningWeekStartKey,
  type StarterTemplateId,
} from "@/lib/paid-jobs";
import { allowanceAuthority, type D1AllowanceActor } from "./allowance";
import { executeD1PersonEffect, type NativePersonResult } from "./person-effect";
import { getD1Database, type D1Store } from "./database";
import { withD1ReadClient, type D1ReadClient, type NativeD1 } from "./read-client";
import { d1WriteCheck } from "./write-check";

const failure = (status: number, error: string, code?: string): EffectResult => ({
  status,
  body: code ? { error, code } : { error },
});

const KID_ROLES = ["child", "teen"];
/** Bounds one household board read; a family's live board is far smaller. */
const JOB_READ_LIMIT = 500;

export type PaidJobStatus = "open" | "waiting" | "approved" | "paid";

export type PaidJobDto = {
  id: string;
  kid_id: string;
  title: string;
  price_cents: number;
  status: PaidJobStatus;
  /** A parent's "have another go" reason, shown only while the job is open. */
  sent_back_reason: string | null;
  completed_at: string | null;
  approved_at: string | null;
};

export type KidEarningsDto = {
  id: string;
  name: string;
  avatar_url: string | null;
  /** Open and waiting-for-check jobs, then approved jobs not yet paid. */
  jobs: PaidJobDto[];
  unpaid_cents: number;
  earned_this_week_cents: number;
  jars: { spend_cents: number; save_cents: number; share_cents: number };
  last_payday: { id: string; total_cents: number; paid_at: string } | null;
};

type ChoreRow = {
  id: string;
  assigned_to: string | null;
  title: string;
  price_cents: number | null;
  status: string;
  verified_notes: string | null;
  completed_at: Date | null;
  verified_at: Date | null;
  payday_id: string | null;
};

const iso = (value: Date | null | undefined) => (value ? value.toISOString() : null);

function jobStatus(row: Pick<ChoreRow, "status" | "payday_id">): PaidJobStatus {
  if (row.status === "verified") return row.payday_id ? "paid" : "approved";
  if (row.status === "completed") return "waiting";
  return "open";
}

function jobDto(row: ChoreRow): PaidJobDto {
  const status = jobStatus(row);
  return {
    id: row.id,
    kid_id: row.assigned_to ?? "",
    title: row.title,
    price_cents: row.price_cents ?? 0,
    status,
    sent_back_reason: status === "open" ? row.verified_notes ?? null : null,
    completed_at: iso(row.completed_at),
    approved_at: iso(row.verified_at),
  };
}

const choreSelect = {
  id: true,
  assigned_to: true,
  title: true,
  price_cents: true,
  status: true,
  verified_notes: true,
  completed_at: true,
  verified_at: true,
  payday_id: true,
} as const;

function normalTitle(title: string): string {
  return title.trim().replace(/\s+/g, " ").toLowerCase();
}

async function readKids(db: D1ReadClient, actor: D1AllowanceActor) {
  return db.user.findMany({
    where:
      actor.role === "parent"
        ? { family_id: actor.familyId, role: { in: KID_ROLES } }
        : { family_id: actor.familyId, id: actor.userId },
    select: { id: true, name: true, avatar_url: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

// ---------------------------------------------------------------------------
// Read

export async function readD1PaidJobs(
  actor: D1AllowanceActor,
  zone: LocalZone,
  database?: D1Store,
  now: Date = new Date(),
): Promise<EffectResult> {
  const store = database ?? (await getD1Database());
  return withD1ReadClient(async (db) => {
    const refusal = await allowanceAuthority(db, actor);
    if (refusal) return refusal;
    const family = await db.family.findUnique({ where: { id: actor.familyId }, select: { payday_weekday: true } });
    const paydayWeekday = family?.payday_weekday ?? 0;
    const kids = await readKids(db, actor);
    const kidIds = kids.map((kid) => kid.id);
    const dayKey = dayKeyFor(zone);
    const weekStart = earningWeekStartKey(dayKey(now), paydayWeekday);
    // The earning week is at most 7 local days; 9 days of slack covers any zone.
    const recentSince = new Date(now.getTime() - 9 * 86_400_000);
    const body = {
      role: actor.role === "parent" ? "parent" : "kid",
      payday_weekday: paydayWeekday,
      week_start: weekStart,
      currency: "CAD",
      price_list: PRICE_LIST,
    };
    if (kidIds.length === 0) return { status: 200, body: { ...body, kids: [] } };
    const [chores, unpaidSums, jarSums, lastPaydays] = await Promise.all([
      // The board: open, waiting and approved-unpaid jobs, plus jobs approved
      // recently (for this week's total even after payday).
      db.chore.findMany({
        where: {
          family_id: actor.familyId,
          kind: "paid",
          assigned_to: { in: kidIds },
          OR: [{ payday_id: null }, { verified_at: { gte: recentSince } }],
        },
        select: choreSelect,
        orderBy: [{ created_at: "asc" }, { id: "asc" }],
        take: JOB_READ_LIMIT,
      }),
      // Exact unpaid totals in SQL, independent of the board's read bound;
      // payday compares against the same sum.
      db.chore.groupBy({
        by: ["assigned_to"],
        where: { family_id: actor.familyId, kind: "paid", assigned_to: { in: kidIds }, status: "verified", payday_id: null },
        _sum: { price_cents: true },
      }),
      db.payday.groupBy({
        by: ["kid_id"],
        where: { family_id: actor.familyId, kid_id: { in: kidIds } },
        _sum: { spend_cents: true, save_cents: true, share_cents: true },
      }),
      Promise.all(
        kidIds.map((kidId) =>
          db.payday.findFirst({
            where: { family_id: actor.familyId, kid_id: kidId },
            select: { id: true, kid_id: true, total_cents: true, paid_at: true },
            orderBy: [{ paid_at: "desc" }, { id: "desc" }],
          }),
        ),
      ),
    ]);

    const order: Record<PaidJobStatus, number> = { waiting: 0, open: 1, approved: 2, paid: 3 };
    const result: KidEarningsDto[] = kids.map((kid) => {
      const own = (chores as ChoreRow[]).filter((row) => row.assigned_to === kid.id);
      const jobs = own
        .filter((row) => !row.payday_id)
        .map(jobDto)
        .sort((a, b) => order[a.status] - order[b.status]);
      const unpaid = unpaidSums.find((row) => row.assigned_to === kid.id)?._sum.price_cents ?? 0;
      const week = own
        .filter((row) => row.status === "verified" && row.verified_at && dayKey(row.verified_at) >= weekStart)
        .reduce((sum, row) => sum + (row.price_cents ?? 0), 0);
      const sums = jarSums.find((row) => row.kid_id === kid.id)?._sum;
      const last = lastPaydays.find((row) => row?.kid_id === kid.id) ?? null;
      return {
        id: kid.id,
        name: kid.name,
        avatar_url: kid.avatar_url ?? null,
        jobs,
        unpaid_cents: unpaid,
        earned_this_week_cents: week,
        jars: {
          spend_cents: sums?.spend_cents ?? 0,
          save_cents: sums?.save_cents ?? 0,
          share_cents: sums?.share_cents ?? 0,
        },
        last_payday: last ? { id: last.id, total_cents: last.total_cents, paid_at: last.paid_at.toISOString() } : null,
      };
    });
    return { status: 200, body: { ...body, kids: result } };
  }, store as unknown as NativeD1);
}

// ---------------------------------------------------------------------------
// Post jobs (one by one or from a starter template)

export type CreatePaidJobsInput = {
  kid_id: string;
  template?: StarterTemplateId;
  jobs?: Array<{ title: string; price_cents: number }>;
};

async function readKid(db: D1ReadClient, actor: D1AllowanceActor, kidId: string) {
  const kid = await db.user.findUnique({ where: { id: kidId }, select: { id: true, family_id: true, role: true } });
  return kid && kid.family_id === actor.familyId && KID_ROLES.includes(kid.role) ? kid : null;
}

export function createD1PaidJobs(
  actor: D1AllowanceActor,
  input: CreatePaidJobsInput,
  key: string | null,
  database?: D1Store,
): Promise<NativePersonResult> {
  return executeD1PersonEffect({
    actor,
    action: "allowance.jobs.create",
    input,
    key,
    database,
    authorize: (db) => allowanceAuthority(db, actor, true),
    plan: async (db) => {
      const kid = await readKid(db, actor, input.kid_id);
      if (!kid) return failure(400, "Pick a kid in your family", "KID_NOT_FOUND");
      // Household price for each job title already on the board, so the same
      // job pays the same for every kid.
      const existing = await db.chore.findMany({
        where: { family_id: actor.familyId, kind: "paid", status: { not: "verified" } },
        select: { title: true, price_cents: true, assigned_to: true },
        take: JOB_READ_LIMIT,
      });
      const householdPrice = new Map<string, number>();
      for (const row of existing) if (row.price_cents) householdPrice.set(normalTitle(row.title), row.price_cents);
      const kidOpen = new Set(existing.filter((row) => row.assigned_to === kid.id).map((row) => normalTitle(row.title)));

      const wanted: Array<{ title: string; price_cents: number }> = [];
      if (input.template) {
        for (const job of STARTER_TEMPLATES[input.template].jobs) {
          const price = householdPrice.get(normalTitle(job.title)) ?? PRICE_LIST[job.size];
          wanted.push({ title: job.title, price_cents: price });
        }
      } else {
        for (const job of input.jobs ?? []) {
          const title = job.title.trim().replace(/\s+/g, " ");
          const known = householdPrice.get(normalTitle(title));
          if (known !== undefined && known !== job.price_cents)
            return failure(409, `"${title}" already pays a different amount. Use the same price, or change it on the board.`, "PRICE_MISMATCH");
          wanted.push({ title, price_cents: job.price_cents });
        }
      }
      // Applying a template twice never doubles a kid's board.
      const seen = new Set(kidOpen);
      const toCreate = wanted.filter((job) => {
        const titleKey = normalTitle(job.title);
        if (seen.has(titleKey)) return false;
        seen.add(titleKey);
        return true;
      });
      const now = new Date();
      const rows = toCreate.map((job, index) => ({
        id: randomUUID(),
        title: job.title,
        price_cents: job.price_cents,
        difficulty: SIZE_DIFFICULTY[sizeForPrice(job.price_cents) ?? "regular"],
        // Keep the posted order stable on the board.
        created_at: now.getTime() + index,
      }));
      const created: PaidJobDto[] = rows.map((row) => ({
        id: row.id,
        kid_id: kid.id,
        title: row.title,
        price_cents: row.price_cents,
        status: "open",
        sent_back_reason: null,
        completed_at: null,
        approved_at: null,
      }));
      return {
        status: 201,
        body: { created, skipped: wanted.length - toCreate.length },
        effects: (session) =>
          rows.map((row) =>
            session
              .prepare(
                `INSERT INTO "Chore"(id,family_id,created_by,title,difficulty,due_date,frequency,assigned_to,kind,price_cents,created_at) VALUES (?1,?2,?3,?4,?5,?6,'once',?7,'paid',?8,?9)`,
              )
              .bind(row.id, actor.familyId, actor.userId, row.title, row.difficulty, now.getTime(), kid.id, row.price_cents, row.created_at),
          ),
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Edit / remove a posted job

export function updateD1PaidJob(
  actor: D1AllowanceActor,
  id: string,
  input: { title?: string; price_cents?: number },
  database?: D1Store,
): Promise<NativePersonResult> {
  return executeD1PersonEffect({
    actor,
    action: "allowance.jobs.update",
    input: { id, ...input },
    key: null,
    database,
    authorize: (db) => allowanceAuthority(db, actor, true),
    plan: async (db) => {
      const job = await db.chore.findFirst({
        where: { id, family_id: actor.familyId, kind: "paid" },
        select: choreSelect,
      });
      if (!job) return failure(404, "Not found");
      if (job.status === "verified")
        return failure(409, "This job is already approved, so its price is set.", "JOB_ALREADY_APPROVED");
      if (input.price_cents !== undefined && !isListPrice(input.price_cents))
        return failure(400, "Pick a price from the price list", "PRICE_NOT_ON_LIST");
      const title = input.title !== undefined ? input.title.trim().replace(/\s+/g, " ") : job.title;
      const price = input.price_cents ?? job.price_cents ?? 0;
      const updated = jobDto({ ...job, title, price_cents: price });
      // Same job, same pay: a new price applies to every not-yet-approved copy
      // of this job on the household board. Matched in JS (Unicode-aware case
      // folding; SQLite lower() is ASCII-only), then updated by id.
      const copies =
        input.price_cents === undefined
          ? []
          : (
              await db.chore.findMany({
                where: { family_id: actor.familyId, kind: "paid", status: { not: "verified" }, id: { not: id } },
                select: { id: true, title: true },
                take: JOB_READ_LIMIT,
              })
            )
              .filter((row) => normalTitle(row.title) === normalTitle(title))
              .map((row) => row.id);
      const difficulty = SIZE_DIFFICULTY[sizeForPrice(price) ?? "regular"];
      return {
        status: 200,
        body: { job: updated },
        effects: (session) => {
          const statements = [
            session
              .prepare(`UPDATE "Chore" SET title=?1,price_cents=?2,difficulty=?3 WHERE id=?4 AND family_id=?5 AND kind='paid' AND status<>'verified'`)
              .bind(title, price, difficulty, id, actor.familyId),
            d1WriteCheck(session, "changes()=1"),
          ];
          for (const copyId of copies)
            statements.push(
              session
                .prepare(`UPDATE "Chore" SET price_cents=?1,difficulty=?2 WHERE id=?3 AND family_id=?4 AND kind='paid' AND status<>'verified'`)
                .bind(price, difficulty, copyId, actor.familyId),
            );
          return statements;
        },
      };
    },
  });
}

export function deleteD1PaidJob(actor: D1AllowanceActor, id: string, database?: D1Store): Promise<NativePersonResult> {
  return executeD1PersonEffect({
    actor,
    action: "allowance.jobs.delete",
    input: { id },
    key: null,
    database,
    authorize: (db) => allowanceAuthority(db, actor, true),
    plan: async (db) => {
      const job = await db.chore.findFirst({ where: { id, family_id: actor.familyId, kind: "paid" }, select: { id: true, status: true } });
      if (!job) return failure(404, "Not found");
      if (job.status === "verified")
        return failure(409, "This job is already approved and counts toward earnings.", "JOB_ALREADY_APPROVED");
      return {
        status: 200,
        body: { success: true },
        effects: (session) => [
          session.prepare(`DELETE FROM "Chore" WHERE id=?1 AND family_id=?2 AND kind='paid' AND status<>'verified'`).bind(id, actor.familyId),
          d1WriteCheck(session, "changes()=1"),
        ],
      };
    },
  });
}

// ---------------------------------------------------------------------------
// Payday

export type PaydayInput = {
  kid_id: string;
  total_cents: number;
  spend_cents: number;
  save_cents: number;
  share_cents: number;
};

export function recordD1Payday(
  actor: D1AllowanceActor,
  input: PaydayInput,
  key: string | null,
  database?: D1Store,
): Promise<NativePersonResult> {
  return executeD1PersonEffect({
    actor,
    action: "allowance.payday",
    input,
    key,
    database,
    authorize: (db) => allowanceAuthority(db, actor, true),
    plan: async (db) => {
      if (!isValidSplit(input.total_cents, input))
        return failure(400, "Spend, Save and Share must add up to the total.", "SPLIT_MISMATCH");
      const kid = await readKid(db, actor, input.kid_id);
      if (!kid) return failure(400, "Pick a kid in your family", "KID_NOT_FOUND");
      const unpaid = await db.chore.findMany({
        where: { family_id: actor.familyId, kind: "paid", assigned_to: kid.id, status: "verified", payday_id: null },
        select: { id: true, price_cents: true },
      });
      const total = unpaid.reduce((sum, row) => sum + (row.price_cents ?? 0), 0);
      if (total === 0) return failure(409, "Nothing to pay yet.", "NOTHING_TO_PAY");
      if (total !== input.total_cents)
        return { status: 409, body: { error: "The total changed. Check the new amount and try again.", code: "TOTAL_CHANGED", unpaid_cents: total } };
      const now = new Date();
      const paydayId = randomUUID();
      const payday = {
        id: paydayId,
        kid_id: kid.id,
        total_cents: total,
        spend_cents: input.spend_cents,
        save_cents: input.save_cents,
        share_cents: input.share_cents,
        paid_by: actor.userId,
        paid_at: now.toISOString(),
        jobs_paid: unpaid.length,
      };
      return {
        status: 201,
        body: { payday },
        effects: (session) => [
          session
            .prepare(
              `INSERT INTO "Payday"(id,family_id,kid_id,total_cents,spend_cents,save_cents,share_cents,paid_by,paid_at,created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)`,
            )
            .bind(paydayId, actor.familyId, kid.id, total, input.spend_cents, input.save_cents, input.share_cents, actor.userId, now.getTime()),
          session
            .prepare(`UPDATE "Chore" SET payday_id=?1 WHERE family_id=?2 AND assigned_to=?3 AND kind='paid' AND status='verified' AND payday_id IS NULL`)
            .bind(paydayId, actor.familyId, kid.id),
          // Exactly the jobs the parent saw are paid: the payout equals them.
          d1WriteCheck(session, `(SELECT COALESCE(SUM(price_cents),0) FROM "Chore" WHERE payday_id=?1 AND family_id=?2)=?3`, [paydayId, actor.familyId, total]),
        ],
      };
    },
  });
}

export function updateD1PaydayWeekday(actor: D1AllowanceActor, weekday: number, database?: D1Store): Promise<NativePersonResult> {
  return executeD1PersonEffect({
    actor,
    action: "allowance.payday.settings",
    input: { weekday },
    key: null,
    database,
    authorize: (db) => allowanceAuthority(db, actor, true),
    plan: async () => ({
      status: 200,
      body: { payday_weekday: weekday },
      effects: (session) => [
        session.prepare(`UPDATE "Family" SET payday_weekday=?1 WHERE id=?2`).bind(weekday, actor.familyId),
        d1WriteCheck(session, "changes()=1"),
      ],
    }),
  });
}
