// Kids' paid jobs, payday and jars on the D1 harness: the real migrations
// (0031 included), routes and chore check. Two households; parents manage, a
// kid reads only their own earnings and jars.

jest.mock("@/lib/notifications-server", () => require("@/__tests__/helpers/two-household").notificationsMock);

import { json, params, routeRequest, snapshotRows, useD1 } from "@/__tests__/helpers/d1-harness";
import * as jobs from "../jobs/route";
import * as job from "../jobs/[id]/route";
import * as payday from "../payday/route";
import { POST as COMPLETE } from "@/app/api/chores/complete/route";
import { POST as UNCOMPLETE } from "@/app/api/chores/uncomplete/route";
import { POST as VERIFY } from "@/app/api/chores/verify/route";
import { STARTER_TEMPLATES, PRICE_LIST } from "@/lib/paid-jobs";

let keySeq = 0;
const key = () => `00000000-0000-4000-8000-${String(++keySeq).padStart(12, "0")}`;

describe("kids' paid jobs — earnings, payday and jars", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({
      id: "family-A",
      features: { allowance: true, chores: true },
      members: [
        { id: "parent-a", role: "parent" },
        { id: "kid-a", role: "child", name: "Kid A" },
        { id: "sib-a", role: "child", name: "Sibling A" },
      ],
    });
    d1.seed.household({
      id: "family-B",
      features: { allowance: true, chores: true },
      members: [{ id: "parent-b", role: "parent" }, { id: "kid-b", role: "child" }],
    });
  });

  const read = async (as: string) => json(await jobs.GET(routeRequest("/api/allowance/jobs", { as, query: { tz: "America/Toronto" } })));
  const kidOf = (body: any, id: string) => body.kids.find((kid: any) => kid.id === id);
  const post = async (as: string, body: unknown) =>
    json(await jobs.POST(routeRequest("/api/allowance/jobs", { as, body, headers: { "Idempotency-Key": key() } })));
  const postOne = async (title: string, price_cents: number, kid_id = "kid-a", as = "parent-a") => {
    const res = await post(as, { kid_id, jobs: [{ title, price_cents }] });
    expect(res.status).toBe(201);
    return res.body.created[0].id as string;
  };
  const complete = (choreId: string, as = "kid-a") => COMPLETE(routeRequest("/api/chores/complete", { as, body: { choreId } }));
  const verify = (choreId: string, decision: "approve" | "reject", as = "parent-a") =>
    VERIFY(routeRequest("/api/chores/verify", { as, body: { choreId, decision, ...(decision === "reject" ? { verificationNotes: "Have another go" } : {}) } }));
  const pay = (as: string, body: Record<string, unknown>) =>
    payday.POST(routeRequest("/api/allowance/payday", { as, body, headers: { "Idempotency-Key": key() } }));
  const chore = (id: string) => d1.get<{ status: string; kind: string; price_cents: number | null; payday_id: string | null }>(
    'SELECT status, kind, price_cents, payday_id FROM "Chore" WHERE id = ?', id)!;

  it("credits a paid job only once a parent approves it", async () => {
    const id = await postOne("Match socks", 25);
    expect(chore(id)).toMatchObject({ kind: "paid", price_cents: 25, status: "pending", payday_id: null });

    expect((await complete(id)).status).toBe(200);
    let kid = kidOf((await read("parent-a")).body, "kid-a");
    expect(kid.unpaid_cents).toBe(0);
    expect(kid.jobs[0]).toMatchObject({ id, status: "waiting", price_cents: 25 });

    expect((await verify(id, "approve")).status).toBe(200);
    kid = kidOf((await read("parent-a")).body, "kid-a");
    expect(kid.unpaid_cents).toBe(25);
    expect(kid.earned_this_week_cents).toBe(25);
    expect(kid.jobs[0]).toMatchObject({ id, status: "approved" });
  });

  it("sending a job back (reject or Undo) credits nothing", async () => {
    const rejected = await postOne("Line up shoes", 25);
    await complete(rejected);
    expect((await verify(rejected, "reject")).status).toBe(200);
    expect(chore(rejected).status).toBe("pending");

    const undone = await postOne("Wipe baseboards", 50);
    await complete(undone);
    expect((await UNCOMPLETE(routeRequest("/api/chores/uncomplete", { as: "parent-a", body: { choreId: undone } }))).status).toBe(200);
    expect(chore(undone).status).toBe("pending");

    const kid = kidOf((await read("kid-a")).body, "kid-a");
    expect(kid.unpaid_cents).toBe(0);
    expect(kid.earned_this_week_cents).toBe(0);
    expect(kid.jobs.find((row: any) => row.id === rejected)).toMatchObject({ status: "open", sent_back_reason: "Have another go" });
  });

  it("family jobs never earn money, even when approved", async () => {
    d1.insert("Chore", { id: "family-job", family_id: "family-A", title: "Make your bed", assigned_to: "kid-a", created_by: "parent-a", due_date: Date.now(), status: "pending" });
    expect(chore("family-job")).toMatchObject({ kind: "family", price_cents: null });
    await complete("family-job");
    expect((await verify("family-job", "approve")).status).toBe(200);
    const kid = kidOf((await read("parent-a")).body, "kid-a");
    expect(kid.unpaid_cents).toBe(0);
    expect(kid.earned_this_week_cents).toBe(0);
    expect(kid.jobs).toEqual([]);
    // Nothing to pay for family jobs.
    const res = await json(await pay("parent-a", { kid_id: "kid-a", total_cents: 10, spend_cents: 10, save_cents: 0, share_cents: 0 }));
    expect(res).toMatchObject({ status: 409, body: { code: "NOTHING_TO_PAY" } });
    // The database refuses a priced family job or an unpriced paid job.
    expect(() => d1.insert("Chore", { id: "bad-1", family_id: "family-A", title: "x", assigned_to: "kid-a", created_by: "parent-a", due_date: Date.now(), kind: "family", price_cents: 50 })).toThrow(/Invalid paid job/);
    expect(() => d1.insert("Chore", { id: "bad-2", family_id: "family-A", title: "x", assigned_to: "kid-a", created_by: "parent-a", due_date: Date.now(), kind: "paid" })).toThrow(/Invalid paid job/);
  });

  it("payday records the payout and jar split and resets the unpaid total", async () => {
    const a = await postOne("Vacuum living room", 100);
    const b = await postOne("Entryway tidy", 50);
    for (const id of [a, b]) {
      await complete(id);
      await verify(id, "approve");
    }
    expect(kidOf((await read("parent-a")).body, "kid-a").unpaid_cents).toBe(150);

    const res = await json(await pay("parent-a", { kid_id: "kid-a", total_cents: 150, spend_cents: 70, save_cents: 60, share_cents: 20 }));
    expect(res.status).toBe(201);
    expect(res.body.payday).toMatchObject({ kid_id: "kid-a", total_cents: 150, spend_cents: 70, save_cents: 60, share_cents: 20, paid_by: "parent-a", jobs_paid: 2 });
    const row = d1.get<Record<string, unknown>>('SELECT * FROM "Payday" WHERE id = ?', res.body.payday.id)!;
    expect(row).toMatchObject({ family_id: "family-A", kid_id: "kid-a", total_cents: 150, spend_cents: 70, save_cents: 60, share_cents: 20, paid_by: "parent-a" });
    expect(chore(a).payday_id).toBe(res.body.payday.id);
    expect(chore(b).payday_id).toBe(res.body.payday.id);

    const kid = kidOf((await read("kid-a")).body, "kid-a");
    expect(kid.unpaid_cents).toBe(0);
    expect(kid.jars).toEqual({ spend_cents: 70, save_cents: 60, share_cents: 20 });
    // Paid-out jobs leave the board but still count toward this week.
    expect(kid.jobs).toEqual([]);
    expect(kid.earned_this_week_cents).toBe(150);
    expect(kid.last_payday).toMatchObject({ total_cents: 150 });

    // A second payday adds to the jars; nothing left means nothing to pay.
    const c = await postOne("Feed the cat", 25);
    await complete(c);
    await verify(c, "approve");
    expect((await pay("parent-a", { kid_id: "kid-a", total_cents: 25, spend_cents: 0, save_cents: 25, share_cents: 0 })).status).toBe(201);
    expect(kidOf((await read("kid-a")).body, "kid-a").jars).toEqual({ spend_cents: 70, save_cents: 85, share_cents: 20 });
    expect((await json(await pay("parent-a", { kid_id: "kid-a", total_cents: 25, spend_cents: 25, save_cents: 0, share_cents: 0 }))).body.code).toBe("NOTHING_TO_PAY");
    // A paid-out job is history: its price cannot change and it cannot be removed.
    expect((await job.PATCH(routeRequest(`/api/allowance/jobs/${a}`, { as: "parent-a", method: "PATCH", body: { price_cents: 25 } }), params({ id: a }))).status).toBe(409);
    expect((await job.DELETE(routeRequest(`/api/allowance/jobs/${a}`, { as: "parent-a", method: "DELETE" }), params({ id: a }))).status).toBe(409);
  });

  it("rejects a jar split that does not add up, and a stale total, changing nothing", async () => {
    const id = await postOne("Bathroom sink and mirror", 50);
    await complete(id);
    await verify(id, "approve");
    const before = snapshotRows(d1, { except: ["IdempotencyRecord"] });

    const bad = await json(await pay("parent-a", { kid_id: "kid-a", total_cents: 50, spend_cents: 20, save_cents: 20, share_cents: 20 }));
    expect(bad).toMatchObject({ status: 400, body: { code: "SPLIT_MISMATCH" } });
    const fractional = await pay("parent-a", { kid_id: "kid-a", total_cents: 50, spend_cents: 25.5, save_cents: 24.5, share_cents: 0 });
    expect(fractional.status).toBe(400);
    const stale = await json(await pay("parent-a", { kid_id: "kid-a", total_cents: 100, spend_cents: 100, save_cents: 0, share_cents: 0 }));
    expect(stale).toMatchObject({ status: 409, body: { code: "TOTAL_CHANGED", unpaid_cents: 50 } });

    expect(snapshotRows(d1, { except: ["IdempotencyRecord"] })).toEqual(before);
    expect(d1.count("Payday")).toBe(0);
  });

  it("keeps households apart: another household cannot read, change or pay", async () => {
    const id = await postOne("Sort laundry bin", 25);
    await complete(id);
    await verify(id, "approve");
    const before = snapshotRows(d1, { except: ["IdempotencyRecord"] });

    const other = await read("parent-b");
    expect(other.status).toBe(200);
    expect(other.body.kids.map((kid: any) => kid.id)).toEqual(["kid-b"]);
    expect(JSON.stringify(other.body)).not.toContain(id);

    expect((await json(await pay("parent-b", { kid_id: "kid-a", total_cents: 25, spend_cents: 25, save_cents: 0, share_cents: 0 }))).body.code).toBe("KID_NOT_FOUND");
    expect((await post("parent-b", { kid_id: "kid-a", template: "younger" })).body.code).toBe("KID_NOT_FOUND");
    expect((await job.PATCH(routeRequest(`/api/allowance/jobs/${id}`, { as: "parent-b", method: "PATCH", body: { title: "Mine now" } }), params({ id }))).status).toBe(404);
    expect((await job.DELETE(routeRequest(`/api/allowance/jobs/${id}`, { as: "parent-b", method: "DELETE" }), params({ id }))).status).toBe(404);
    // Another household's parent cannot approve this household's job either.
    expect((await verify(id, "approve", "parent-b")).status).not.toBe(200);

    expect(snapshotRows(d1, { except: ["IdempotencyRecord"] })).toEqual(before);
    expect(kidOf((await read("parent-a")).body, "kid-a").unpaid_cents).toBe(25);
  });

  it("a kid sees only their own jobs, earnings and jars, and cannot manage or pay", async () => {
    const mine = await postOne("Match socks", 25, "kid-a");
    const sibling = await postOne("Match socks", 25, "sib-a");
    await complete(sibling, "sib-a");
    await verify(sibling, "approve");

    const view = await read("kid-a");
    expect(view.status).toBe(200);
    expect(view.body.role).toBe("kid");
    expect(view.body.kids.map((kid: any) => kid.id)).toEqual(["kid-a"]);
    expect(view.body.kids[0].jobs.map((row: any) => row.id)).toEqual([mine]);
    expect(JSON.stringify(view.body)).not.toContain(sibling);
    expect(JSON.stringify(view.body)).not.toContain("sib-a");

    const before = snapshotRows(d1, { except: ["IdempotencyRecord"] });
    expect((await pay("kid-a", { kid_id: "kid-a", total_cents: 25, spend_cents: 25, save_cents: 0, share_cents: 0 })).status).toBe(403);
    expect((await jobs.POST(routeRequest("/api/allowance/jobs", { as: "kid-a", body: { kid_id: "kid-a", template: "older" } }))).status).toBe(403);
    expect((await job.PATCH(routeRequest(`/api/allowance/jobs/${mine}`, { as: "kid-a", method: "PATCH", body: { price_cents: 100 } }), params({ id: mine }))).status).toBe(403);
    expect((await payday.PATCH(routeRequest("/api/allowance/payday", { as: "kid-a", method: "PATCH", body: { payday_weekday: 3 } }))).status).toBe(403);
    expect(snapshotRows(d1, { except: ["IdempotencyRecord"] })).toEqual(before);
    // A kid cannot approve their own job.
    await complete(mine);
    const afterTick = snapshotRows(d1, { except: ["IdempotencyRecord"] });
    expect((await verify(mine, "approve", "kid-a")).status).toBe(403);
    expect(snapshotRows(d1, { except: ["IdempotencyRecord"] })).toEqual(afterTick);
    expect(kidOf((await read("kid-a")).body, "kid-a").unpaid_cents).toBe(0);
  });

  it("returns 401 without a session and 403 when allowance is off", async () => {
    expect((await jobs.GET(routeRequest("/api/allowance/jobs"))).status).toBe(401);
    d1.seed.household({ id: "family-C", features: { allowance: false }, members: [{ id: "parent-c", role: "parent" }] });
    expect((await jobs.GET(routeRequest("/api/allowance/jobs", { as: "parent-c" }))).status).toBe(403);
  });

  it("applies a starter set with the shared prices, once, and lets a parent reprice it everywhere", async () => {
    const first = await post("parent-a", { kid_id: "kid-a", template: "younger" });
    expect(first.status).toBe(201);
    expect(first.body.created).toHaveLength(STARTER_TEMPLATES.younger.jobs.length);
    for (const created of first.body.created) {
      const template = STARTER_TEMPLATES.younger.jobs.find((row) => row.title === created.title)!;
      expect(created.price_cents).toBe(PRICE_LIST[template.size]);
    }
    const again = await post("parent-a", { kid_id: "kid-a", template: "younger" });
    expect(again.body).toMatchObject({ created: [], skipped: STARTER_TEMPLATES.younger.jobs.length });

    // Same job, same pay: posting "Match socks" to a sibling at another price is refused…
    const mismatch = await post("parent-a", { kid_id: "sib-a", jobs: [{ title: "match socks", price_cents: 50 }] });
    expect(mismatch).toMatchObject({ status: 409, body: { code: "PRICE_MISMATCH" } });
    // …and repricing it updates every open copy in the household.
    const sib = await postOne("Match socks", 25, "sib-a");
    const socks = first.body.created.find((row: any) => row.title === "Match socks").id;
    const repriced = await job.PATCH(routeRequest(`/api/allowance/jobs/${socks}`, { as: "parent-a", method: "PATCH", body: { price_cents: 50 } }), params({ id: socks }));
    expect(repriced.status).toBe(200);
    expect(chore(socks).price_cents).toBe(50);
    expect(chore(sib).price_cents).toBe(50);
    // Prices come only from the price list.
    const offList = await job.PATCH(routeRequest(`/api/allowance/jobs/${socks}`, { as: "parent-a", method: "PATCH", body: { price_cents: 40 } }), params({ id: socks }));
    expect(offList.status).toBe(400);
    // Removing an open job works.
    expect((await job.DELETE(routeRequest(`/api/allowance/jobs/${sib}`, { as: "parent-a", method: "DELETE" }), params({ id: sib }))).status).toBe(200);
    expect(d1.count("Chore", "id = ?", sib)).toBe(0);
  });

  it("stores a household payday day, Sunday by default", async () => {
    expect((await read("parent-a")).body.payday_weekday).toBe(0);
    const res = await payday.PATCH(routeRequest("/api/allowance/payday", { as: "parent-a", method: "PATCH", body: { payday_weekday: 5 } }));
    expect(res.status).toBe(200);
    expect((await read("parent-a")).body.payday_weekday).toBe(5);
    expect((await read("parent-b")).body.payday_weekday).toBe(0);
    expect((await payday.PATCH(routeRequest("/api/allowance/payday", { as: "parent-a", method: "PATCH", body: { payday_weekday: 7 } }))).status).toBe(400);
  });
});
