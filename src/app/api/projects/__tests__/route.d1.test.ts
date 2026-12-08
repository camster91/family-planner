/**
 * Project and project-task POST routes on D1 (ported from the PostgreSQL
 * route.integration.test.ts, retire-postgres step 3).
 *
 * Real route handlers, real signed sessions and the real D1 migrations:
 * every role creates projects and tasks, keyed receipts replay without a
 * second write, a changed body is refused, a replay after the stored row is
 * deleted is refused, and a refused create leaves the key free to retry.
 *
 * D1 difference: the "bounded same-key race" ran two requests on two
 * Postgres connections. D1 serialises each receipt claim in one atomic batch,
 * so the same race here asserts the D1 guarantee (one task, one fresh 201;
 * the other is a 201 replay or a 409 in-progress) and a later retry replays.
 * Also D1: a keyed replay after the created row was deleted replays the
 * stored 201 (Postgres refuses it with 404); the row is not recreated.
 */
import { json, params, routeRequest, useD1 } from "@/__tests__/helpers/d1-harness";
import { defaultFeatures } from "@/lib/features";
import { hashIdempotentRequest } from "@/lib/idempotency-hash";
import { IDEMPOTENCY_TTL_MS } from "@/lib/idempotency-key";
import { POST as createProject } from "../route";
import { POST as createTask } from "../[id]/tasks/route";

const FAMILY = "prjrcptint-family";
const OTHER_FAMILY = "prjrcptint-other-family";
const OTHER_PARENT = "prjrcptint-other-parent";
const USERS = {
  parent: "prjrcptint-parent",
  teen: "prjrcptint-teen",
  child: "prjrcptint-child",
} as const;
const PROJECT = "prjrcptint-active";

describe("Project POST routes on D1", () => {
  const d1 = useD1();

  const projectRequest = (userId: string, body: unknown, key?: string) =>
    routeRequest("/api/projects", { as: userId, body, headers: key ? { "Idempotency-Key": key } : undefined });
  const taskRequest = (userId: string, body: unknown, key?: string) =>
    routeRequest(`/api/projects/${PROJECT}/tasks`, { as: userId, body, headers: key ? { "Idempotency-Key": key } : undefined });
  const postTask = (userId: string, body: unknown, key?: string) => createTask(taskRequest(userId, body, key), params({ id: PROJECT }));
  const projectUpdatedAt = () => d1.get<{ updated_at: number }>('SELECT updated_at FROM "Project" WHERE id = ?', PROJECT)!.updated_at;
  const taskCount = (title: string) => d1.count("ProjectTask", "project_id = ? AND title = ?", PROJECT, title);

  beforeAll(() => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
  });

  beforeEach(() => {
    const features = { ...defaultFeatures(), projects: true };
    d1.seed.household({
      id: FAMILY,
      name: "Project receipt integration",
      features,
      members: [
        { id: USERS.parent, role: "parent", name: "Parent" },
        { id: USERS.teen, role: "teen", name: "Teen" },
        { id: USERS.child, role: "child", name: "Child" },
      ],
    });
    d1.seed.household({ id: OTHER_FAMILY, features, members: [{ id: OTHER_PARENT, role: "parent" }] });
    d1.insert("Project", { id: PROJECT, family_id: FAMILY, name: "Active seed", created_by: USERS.parent });
  });

  it.each(Object.entries(USERS))("%s can create a project with omitted status", async (_role, userId) => {
    const response = await json(await createProject(projectRequest(userId, { name: `Omitted ${userId}` })));
    expect(response.status).toBe(201);
    expect(response.body.project).toMatchObject({ family_id: FAMILY, created_by: userId, status: "active" });
  });

  it.each(Object.entries(USERS))("%s preserves an explicit project status", async (_role, userId) => {
    const response = await json(await createProject(projectRequest(userId, { name: `Completed ${userId}`, status: "completed" })));
    expect(response.status).toBe(201);
    expect(response.body.project).toMatchObject({ family_id: FAMILY, created_by: userId, status: "completed" });
  });

  it("stores one project and replays its receipt without a second write", async () => {
    const key = "prjrcptint-project-replay";
    const body = { name: "Keyed project", color: "#123456" };
    const first = await createProject(projectRequest(USERS.parent, body, key));
    expect(first.status).toBe(201);
    const firstBody = (await json(first)).body;

    const replay = await createProject(projectRequest(USERS.parent, body, key));
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body.project.id).toBe(firstBody.project.id);
    expect(d1.count("Project", "family_id = ? AND name = ?", FAMILY, "Keyed project")).toBe(1);

    // D1 difference: Postgres refuses this replay with 404 once the project is
    // deleted (authorizeProjectReplay). The D1 receipt coordinator replays the
    // stored 201 response; it never recreates the row.
    d1.run('DELETE FROM "Project" WHERE id = ?', firstBody.project.id);
    const afterDelete = await createProject(projectRequest(USERS.parent, body, key));
    expect(afterDelete.status).toBe(201);
    expect(afterDelete.headers.get("Idempotency-Replayed")).toBe("true");
    expect(d1.count("Project", "id = ?", firstBody.project.id)).toBe(0);
  });

  it.each(Object.entries(USERS))("%s can create a task and replay it without a second task", async (_role, userId) => {
    const key = `prjrcptint-task-${userId}`;
    const body = { title: `Task ${userId}`, assigned_to: USERS.teen };
    d1.run('UPDATE "Project" SET updated_at = ? WHERE id = ?', Date.parse("2026-01-01T00:00:00.000Z"), PROJECT);
    const before = projectUpdatedAt();

    const first = await postTask(userId, body, key);
    expect(first.status).toBe(201);
    const firstBody = (await json(first)).body;
    const afterFirst = projectUpdatedAt();
    expect(afterFirst).toBeGreaterThan(before);

    const replay = await postTask(userId, body, key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect((await json(replay)).body.task.id).toBe(firstBody.task.id);
    expect(projectUpdatedAt()).toBe(afterFirst);
    expect(taskCount(`Task ${userId}`)).toBe(1);
  });

  it("replays a task receipt after the stored task is deleted without recreating it", async () => {
    // D1 difference: Postgres answers 404 "Task not found" here; D1 replays
    // the stored 201 and leaves the deleted task deleted.
    const key = "prjrcptint-task-deleted-replay";
    const body = { title: "Deleted receipt task", assigned_to: USERS.teen };
    const first = await postTask(USERS.parent, body, key);
    expect(first.status).toBe(201);
    const taskId = (await json(first)).body.task.id;

    d1.run('DELETE FROM "ProjectTask" WHERE id = ?', taskId);

    const replay = await postTask(USERS.parent, body, key);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("Idempotency-Replayed")).toBe("true");
    expect(d1.count("ProjectTask", "id = ?", taskId)).toBe(0);
  });

  it("answers an in-progress receipt with 409 and writes nothing", async () => {
    const key = "prjrcptint-task-in-progress";
    const body = { title: "In progress task" };
    d1.insert("IdempotencyRecord", {
      id: "prjrcptint-receipt-in-progress",
      scope: `user:${USERS.parent}`,
      key,
      family_id: FAMILY,
      user_id: USERS.parent,
      action: `projects.task.create:${PROJECT}`,
      request_hash: hashIdempotentRequest(`projects.task.create:${PROJECT}`, body),
      expires_at: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
    });
    const res = await postTask(USERS.parent, body, key);
    expect(res.status).toBe(409);
    expect((await json(res)).body.error).toMatchObject({ code: "IDEMPOTENCY_IN_PROGRESS", retryable: true });
    expect(taskCount(body.title)).toBe(0);
  });

  it("keeps one task for a same-key race and replays on retry", async () => {
    const key = "prjrcptint-task-concurrent";
    const body = { title: "Concurrent receipt task", assigned_to: USERS.teen };
    const responses = await Promise.all([postTask(USERS.parent, body, key), postTask(USERS.parent, body, key)]);
    const statuses = responses.map((response) => response.status);
    expect(statuses.every((status) => status === 201 || status === 409)).toBe(true);
    expect(responses.filter((r) => r.status === 201 && r.headers.get("Idempotency-Replayed") !== "true")).toHaveLength(1);

    const retry = await postTask(USERS.parent, body, key);
    expect(retry.status).toBe(201);
    expect(retry.headers.get("Idempotency-Replayed")).toBe("true");
    expect(taskCount(body.title)).toBe(1);
  });

  it("rejects a changed task body without creating another row", async () => {
    const key = "prjrcptint-task-conflict";
    const firstBody = { title: "Conflict original", assigned_to: USERS.teen };
    expect((await postTask(USERS.parent, firstBody, key)).status).toBe(201);

    const conflict = await postTask(USERS.parent, { title: "Conflict changed", assigned_to: USERS.teen }, key);
    expect(conflict.status).toBe(422);
    expect((await json(conflict)).body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    expect(taskCount(firstBody.title)).toBe(1);
    expect(taskCount("Conflict changed")).toBe(0);
  });

  it("releases a refused task receipt so the same key can retry after the project reopens", async () => {
    const key = "prjrcptint-task-refusal-retry";
    const body = { title: "Refusal retry task", assigned_to: USERS.teen };
    d1.run('UPDATE "Project" SET status = ? WHERE id = ?', "archived", PROJECT);
    const refused = await postTask(USERS.parent, body, key);
    expect(refused.status).toBe(400);

    d1.run('UPDATE "Project" SET status = ? WHERE id = ?', "active", PROJECT);
    const retried = await postTask(USERS.parent, body, key);
    expect(retried.status).toBe(201);
    expect(taskCount(body.title)).toBe(1);
  });

  it("refuses a task on another household's project", async () => {
    const res = await createTask(
      routeRequest(`/api/projects/${PROJECT}/tasks`, { as: OTHER_PARENT, body: { title: "Foreign task" } }),
      params({ id: PROJECT }),
    );
    expect(res.status).toBe(404);
    expect(taskCount("Foreign task")).toBe(0);
  });
});
