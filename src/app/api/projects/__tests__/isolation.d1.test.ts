// Two-household isolation for the projects API (#102) on D1: projects, tasks
// and send-to-calendar. The projects feature is on for both households
// through the real gate, so a 401 here is the session check.
import { routeRequest, params, useD1 } from "@/__tests__/helpers/d1-harness";
import { snapshotRows } from "@/__tests__/helpers/d1-harness";
import * as projects from "../route";
import * as project from "../[id]/route";
import * as tasks from "../[id]/tasks/route";
import * as task from "../[id]/tasks/[taskId]/route";
import { POST as sendToCalendar } from "../[id]/send-to-calendar/route";

const FAM = "projd1-family";
const FAM2 = "projd1-family-2";
const PARENT = "projd1-parent";
const OTHER = "projd1-other";
const PROJECT = "projd1-project";
const TASK = "projd1-task";

describe("projects — two households on D1", () => {
  const d1 = useD1();

  beforeEach(() => {
    d1.seed.household({ id: FAM, features: { projects: true }, members: [{ id: PARENT, role: "parent" }] });
    d1.seed.household({ id: FAM2, features: { projects: true }, members: [{ id: OTHER, role: "parent" }] });
    d1.insert("Project", [
      { id: PROJECT, family_id: FAM, name: "Home garage", created_by: PARENT },
      { id: "projd1-project-2", family_id: FAM2, name: "FOREIGN garage", created_by: OTHER },
    ]);
    d1.insert("ProjectTask", [
      { id: TASK, project_id: PROJECT, title: "Home sweep" },
      { id: "projd1-task-2", project_id: "projd1-project-2", title: "FOREIGN sweep" },
    ]);
  });

  it("returns 401 to an unauthenticated caller on every handler and writes nothing", async () => {
    const before = snapshotRows(d1);
    const path = `/api/projects/${PROJECT}`;
    const P = params({ id: PROJECT });
    const statuses = [
      (await projects.GET(routeRequest("/api/projects"))).status,
      (await projects.POST(routeRequest("/api/projects", { body: { name: "x" } }))).status,
      (await project.GET(routeRequest(path), P)).status,
      (await project.PATCH(routeRequest(path, { method: "PATCH", body: { name: "x" } }), P)).status,
      (await project.DELETE(routeRequest(path, { method: "DELETE" }), P)).status,
      (await tasks.GET(routeRequest(`${path}/tasks`), P)).status,
      (await tasks.POST(routeRequest(`${path}/tasks`, { body: { title: "x" } }), P)).status,
      (await task.PATCH(routeRequest(`${path}/tasks/${TASK}`, { method: "PATCH", body: { completed: true } }), params({ id: PROJECT, taskId: TASK }))).status,
      (await task.DELETE(routeRequest(`${path}/tasks/${TASK}`, { method: "DELETE" }), params({ id: PROJECT, taskId: TASK }))).status,
      (await sendToCalendar(routeRequest(`${path}/send-to-calendar`, { method: "POST" }), P)).status,
    ];
    expect(new Set(statuses)).toEqual(new Set([401]));
    expect(snapshotRows(d1)).toEqual(before);
  });

  it("a signed-in parent's overview lists only their own household's projects", async () => {
    const res = await projects.GET(routeRequest("/api/projects", { as: PARENT }));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("Home garage");
    expect(text).not.toContain("FOREIGN");
  });
});
