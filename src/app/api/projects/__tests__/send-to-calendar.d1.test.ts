/**
 * POST /api/projects/[id]/send-to-calendar on D1 (ported from the PostgreSQL
 * send-to-calendar.integration.test.ts, retire-postgres step 3).
 *
 * Postgres serialised two sends with a lock on the project row. On D1 each
 * event INSERT in the send's batch carries its own NOT EXISTS guard on the
 * task's source_uid, so two sends at once (a double tap) still create each
 * task's event once, and a send whose read is overtaken by another send's
 * write creates only what is left. The "waits for the lock" timing assertion
 * has no D1 counterpart (no locks); the guarded batch is asserted instead.
 */
import { json, params, routeRequest, setCloudflareTestEnv, useD1, type HarnessStatement } from "@/__tests__/helpers/d1-harness";
import type { D1Store } from "@/lib/cloudflare/database";
import { defaultFeatures } from "@/lib/features";
import { projectTaskUid } from "@/lib/project-calendar";
import { POST } from "../[id]/send-to-calendar/route";

const FAM = "stcint-family";
const OTHER_FAM = "stcint-other-family";
const PARENT = "stcint-parent";
const OTHER_PARENT = "stcint-other-parent";
const PROJECT = "stcint-project";

describe("send to calendar on D1", () => {
  const d1 = useD1();

  const send = (as = PARENT) =>
    POST(routeRequest(`/api/projects/${PROJECT}/send-to-calendar`, { as, body: { timeZone: "UTC" } }), params({ id: PROJECT }));
  const eventCount = () => d1.count("Event", "family_id = ? AND project_id = ?", FAM, PROJECT);

  beforeEach(() => {
    const features = { ...defaultFeatures(), projects: true };
    d1.seed.household({ id: FAM, name: "STC", features, members: [{ id: PARENT, role: "parent", name: "Robin" }] });
    d1.seed.household({ id: OTHER_FAM, features, members: [{ id: OTHER_PARENT, role: "parent" }] });
    d1.insert("Project", { id: PROJECT, family_id: FAM, name: "Garage", created_by: PARENT });
    d1.insert(
      "ProjectTask",
      [1, 2, 3].map((n) => ({ id: `stcint-task-${n}`, project_id: PROJECT, title: `Task ${n}`, due_date: new Date(`2026-10-1${n}T00:00:00Z`) })),
    );
  });

  it("two concurrent sends create each event once", async () => {
    const results = await Promise.all([send(), send()]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const bodies = await Promise.all(results.map(async (r) => (await json(r)).body));
    expect(bodies.map((b) => b.eventsCreated).sort()).toEqual([0, 3]);

    const events = d1.all<{ source_uid: string }>('SELECT source_uid FROM "Event" WHERE family_id = ? AND project_id = ?', FAM, PROJECT);
    expect(events).toHaveLength(3);
    expect(new Set(events.map((e) => e.source_uid)).size).toBe(3);

    // A later send finds everything already on the calendar.
    expect((await json(await send())).body.eventsCreated).toBe(0);
    expect(eventCount()).toBe(3);
  });

  it("a send overtaken by another send's write creates only what is left", async () => {
    // Between this send's read of the unsent tasks and its write batch,
    // another send commits task 1's event.
    const real = d1.db;
    let overtaken = false;
    const intercept = (session: D1Store): D1Store =>
      ({
        ...session,
        prepare: (q: string) => session.prepare(q),
        batch: async (statements: HarnessStatement[]) => {
          if (!overtaken) {
            overtaken = true;
            d1.insert("Event", {
              id: "stcint-other-send",
              family_id: FAM,
              title: "Task 1",
              start_time: new Date("2026-10-11T00:00:00Z"),
              end_time: new Date("2026-10-11T23:59:00Z"),
              event_type: "other",
              is_task: true,
              project_id: PROJECT,
              source_uid: projectTaskUid("stcint-task-1"),
              created_by: PARENT,
            });
          }
          return (session as unknown as { batch: (s: HarnessStatement[]) => Promise<unknown> }).batch(statements);
        },
      }) as unknown as D1Store;
    setCloudflareTestEnv({ DB: { ...intercept(real), withSession: () => intercept(real.withSession("first-primary") as unknown as D1Store) } });

    const body = (await json(await send())).body;
    expect(overtaken).toBe(true);
    expect(body.eventsCreated).toBe(2);
    expect(eventCount()).toBe(3);
  });

  it("refuses another household's project", async () => {
    const res = await send(OTHER_PARENT);
    expect(res.status).toBe(404);
    expect(eventCount()).toBe(0);
  });
});
