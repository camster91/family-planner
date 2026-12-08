// Two-household isolation for the projects API (#102): projects, tasks and
// send-to-calendar.

jest.mock("next/server", () => require("@/__tests__/helpers/two-household").nextServerMock);
jest.mock("next/headers", () => require("@/__tests__/helpers/two-household").nextHeadersMock);
jest.mock("@/lib/session", () => require("@/__tests__/helpers/two-household").sessionMock);
jest.mock("@/lib/feature-gate-server", () => ({ featureGate: async () => null }));

import * as projects from "../route";
import * as project from "../[id]/route";
import * as tasks from "../[id]/tasks/route";
import * as task from "../[id]/tasks/[taskId]/route";
import { POST as sendToCalendar } from "../[id]/send-to-calendar/route";
import { db, req, params, bodyOf, writesTo, expectDenied, expectNoForeignData, fakePrisma, type UserKey } from "@/__tests__/helpers/two-household";

// The shared in-memory Prisma fixture supports grouped rows but intentionally
// only implements the aggregate shapes used by most routes.  This overview
// asks for Prisma's `_count._all` shape, so provide that narrow adapter here
// while retaining the route's household filter and completed grouping.
const originalProjectTaskGroupBy = fakePrisma.projectTask.groupBy;

describe("projects — two households", () => {
  beforeEach(() => {
    db.reset();
    // The real route gate is mocked in this in-memory suite; keep the helper's
    // transaction-level effective-feature check honest with an enabled family.
    db.find("family", "family-A")!.features = { projects: true };
    db.find("family", "family-B")!.features = { projects: true };
    fakePrisma.projectTask.groupBy = async ({ where }: { where: { project_id: { in: string[] }; project: { family_id: string } } }) => {
      const allowed = new Set(where.project_id.in);
      const grouped = new Map<string, { project_id: string; completed: boolean; count: number }>();
      for (const task of db.rows("projectTask")) {
        if (!allowed.has(String(task.project_id))) continue;
        if (db.find("project", String(task.project_id))?.family_id !== where.project.family_id) continue;
        const key = `${task.project_id}\u0000${Boolean(task.completed)}`;
        const current = grouped.get(key);
        if (current) current.count += 1;
        else grouped.set(key, { project_id: String(task.project_id), completed: Boolean(task.completed), count: 1 });
      }
      return [...grouped.values()].map(({ project_id, completed, count }) => ({
        project_id,
        completed,
        _count: { _all: count },
      }));
    };
  });

  afterEach(() => {
    fakePrisma.projectTask.groupBy = originalProjectTaskGroupBy;
  });

  it("returns 401 to an unauthenticated caller on every handler", async () => {
    const statuses = [
      (await projects.GET(req())).status,
      (await projects.POST(req({ body: { name: "x" } }))).status,
      (await project.GET(req(), params({ id: "proj-a" }))).status,
      (await project.PATCH(req({ body: { name: "x" } }), params({ id: "proj-a" }))).status,
      (await project.DELETE(req(), params({ id: "proj-a" }))).status,
      (await tasks.GET(req(), params({ id: "proj-a" }))).status,
      (await tasks.POST(req({ body: { title: "x" } }), params({ id: "proj-a" }))).status,
      (await task.PATCH(req({ body: { completed: true } }), params({ id: "proj-a", taskId: "task-a" }))).status,
      (await task.DELETE(req(), params({ id: "proj-a", taskId: "task-a" }))).status,
      (await sendToCalendar(req(), params({ id: "proj-a" }))).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(db.writes).toHaveLength(0);
  });
  // Route inventory F-5 (#289): the tasks route now has an in-app caller
  // ("Add task" on the project page); its lookups are household-scoped, so a
  // foreign project or assignee is the same 404 as a missing one.
});
