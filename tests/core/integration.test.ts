/**
 * Runs the core tools against a real Vikunja (2.8.0 or newer). Disposable instance only:
 *   RUN_INTEGRATION=1 VIKUNJA_URL=http://localhost:3457 VIKUNJA_TOKEN=<api token> npx vitest run tests/core
 * The token is read from the environment and never stored in the repository.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VikunjaClient } from "../../src/server/vikunja/client.js";
import { captureTools, testConfig } from "./harness.js";

const enabled = process.env.RUN_INTEGRATION === "1";
const url = (process.env.VIKUNJA_URL ?? "").replace(/\/+$/, "");
const token = process.env.VIKUNJA_TOKEN ?? "";

describe.skipIf(!enabled)("core tools against a live Vikunja", () => {
  if (enabled && (!url || !token)) throw new Error("RUN_INTEGRATION=1 needs VIKUNJA_URL and VIKUNJA_TOKEN");

  const config = testConfig({ vikunjaUrl: url, vikunjaToken: token, timezone: "Europe/Warsaw" });
  const client = new VikunjaClient(url, token);
  const { call } = captureTools(client, config);
  const stamp = Date.now().toString(36);
  const projectTitle = `mcp-core-it-${stamp}`;
  const labelTitle = `it-label-${stamp}`;
  let projectId = 0;
  let labelId = 0;
  let taskA = 0;
  let taskB = 0;
  let userId = 0;
  const cleanupProjects: number[] = [];

  beforeAll(async () => {
    const created = await call("vikunja_create_project", { title: projectTitle, description: "temporary" });
    expect(created.isError, created.text).toBe(false);
    projectId = created.json.id;
    cleanupProjects.push(projectId);
  });

  afterAll(async () => {
    for (const id of cleanupProjects) await client.deleteProject(id).catch(() => undefined);
    if (labelId) await client.deleteLabel(labelId).catch(() => undefined);
  });

  it("workspace metadata lists the new project", async () => {
    const r = await call("vikunja_workspace_metadata");
    expect(r.isError, r.text).toBe(false);
    expect(r.json.quickLookup.projectIdByName[projectTitle.toLowerCase()]).toBe(projectId);
    expect(typeof r.json.statistics.openTasks).toBe("number");
  });

  it("lists, updates and filters projects", async () => {
    const list = await call("vikunja_list_projects", { filters: { search: projectTitle } });
    expect(list.json.count).toBe(1);
    const upd = await call("vikunja_update_project", { id: projectId, description: "still temporary", is_favorite: true });
    expect(upd.json).toMatchObject({ id: projectId, is_favorite: true });
    expect(upd.json.description).toContain("still temporary");
  });

  it("manages labels", async () => {
    const created = await call("vikunja_manage_label", { action: "create", title: labelTitle, color: "#12ab34" });
    expect(created.isError, created.text).toBe(false);
    labelId = created.json.id;
    expect(created.json.color).toBe("#12ab34");
    const again = await call("vikunja_manage_label", { action: "create", title: labelTitle.toUpperCase() });
    expect(again.json.already_existed).toBe(true);
    const renamed = await call("vikunja_manage_label", { action: "update", id: labelId, description: "it" });
    expect(renamed.isError, renamed.text).toBe(false);
  });

  it("finds users", async () => {
    const r = await call("vikunja_find_users", { project_id: projectId });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.count).toBeGreaterThan(0);
    userId = r.json.users[0].id;
  });

  it("creates a task by project name with labels, priority, percent, dates, reminder, recurrence and assignee", async () => {
    const r = await call("vikunja_create_task", {
      title: "Alpha task",
      project_name: projectTitle,
      description: "Some **markdown**",
      labels: [labelTitle.toUpperCase(), `${labelTitle}-nope`],
      priority: "high",
      percent_done: 40,
      due_date: "2026-08-01",
      start_date: "2026-07-30T09:00",
      repeat_every: "1w",
      reminders: [{ relative_period: -3600, relative_to: "due_date" }],
      assignee_ids: [userId],
    });
    expect(r.isError, r.text).toBe(false);
    taskA = r.json.id;
    expect(r.json).toMatchObject({ project_id: projectId, priority: "high", percent_done: 40 });
    expect(r.json.labels.map((l: any) => l.id)).toEqual([labelId]);
    expect(r.json.due_date).toBe("2026-08-01T23:59:00+02:00");
    expect(r.json.start_date).toBe("2026-07-30T09:00:00+02:00");
    expect(r.json.repeat).toMatchObject({ every: "1w", every_seconds: 604800 });
    expect(r.json.reminders).toHaveLength(1);
    expect(r.json.assignees.map((a: any) => a.id)).toEqual([userId]);
    expect(r.json.description).toContain("markdown");
    expect(r.json.next.join(" ")).toContain("Unknown label");

    const b = await call("vikunja_create_task", { title: "Beta task", project_id: projectId, priority: 1 });
    expect(b.isError, b.text).toBe(false);
    taskB = b.json.id;
  });

  it("gets a task with comments and relations", async () => {
    const c = await call("vikunja_add_comment", { task_id: taskA, comment: "first *note*" });
    expect(c.isError, c.text).toBe(false);
    const r = await call("vikunja_get_task", { id: taskA });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.comments).toHaveLength(1);
    expect(r.json.comments[0].comment).toContain("first");
    expect(r.json.title).toBe("Alpha task");
  });

  it("links and unlinks tasks", async () => {
    const link = await call("vikunja_link_tasks", { task_id: taskA, other_task_id: taskB, relation_kind: "subtask" });
    expect(link.isError, link.text).toBe(false);
    const view = await call("vikunja_get_task", { id: taskA, include_comments: false });
    expect(JSON.stringify(view.json.related_tasks)).toContain("subtask");
    const inverse = await call("vikunja_get_task", { id: taskB, include_comments: false });
    expect(JSON.stringify(inverse.json.related_tasks)).toContain("parenttask");
    const dup = await call("vikunja_link_tasks", { task_id: taskA, other_task_id: taskB, relation_kind: "subtask" });
    expect(dup.isError).toBe(true);
    expect(dup.json.next.length).toBeGreaterThan(0);
    const unlink = await call("vikunja_link_tasks", { task_id: taskA, other_task_id: taskB, relation_kind: "subtask", action: "unlink" });
    expect(unlink.isError, unlink.text).toBe(false);
  });

  it("lists tasks with structured, label, raw, search and sort filters", async () => {
    const all = await call("vikunja_list_tasks", { filters: { project_id: projectId }, sort_by: "priority", order_by: "desc" });
    expect(all.isError, all.text).toBe(false);
    expect(all.json.total).toBe(2);
    expect(all.json.tasks.map((t: any) => t.id)).toEqual([taskA, taskB]);

    const byLabel = await call("vikunja_list_tasks", { filters: { project_id: projectId, labels: [labelTitle] } });
    expect(byLabel.json.tasks.map((t: any) => t.id)).toEqual([taskA]);

    const prio = await call("vikunja_list_tasks", { filters: { project_id: projectId, priority_min: "high" } });
    expect(prio.json.tasks.map((t: any) => t.id)).toEqual([taskA]);

    const raw = await call("vikunja_list_tasks", { filters: { project_id: projectId, raw_filter: "priority = 1 || priority = 3" } });
    expect(raw.json.total).toBe(2);

    const due = await call("vikunja_list_tasks", { filters: { project_id: projectId, due_date_from: "2026-08-01", due_date_to: "2026-08-02" } });
    expect(due.json.tasks.map((t: any) => t.id)).toEqual([taskA]);

    const pct = await call("vikunja_list_tasks", { filters: { project_id: projectId, percent_done_min: 30 } });
    expect(pct.json.tasks.map((t: any) => t.id)).toEqual([taskA]);

    const search = await call("vikunja_list_tasks", { filters: { project_id: projectId, search: "Beta" } });
    expect(search.json.tasks.map((t: any) => t.id)).toEqual([taskB]);

    const mine = await call("vikunja_list_tasks", { filters: { project_id: projectId, assignee_id: userId } });
    expect(mine.json.tasks.map((t: any) => t.id)).toEqual([taskA]);

    const bad = await call("vikunja_list_tasks", { filters: { raw_filter: "nonsense ===" } });
    expect(bad.isError).toBe(true);
    expect(bad.json.next.length).toBeGreaterThan(0);
  });

  it("updates a task: fields, labels replace, clear dates, done", async () => {
    const r = await call("vikunja_update_task", {
      id: taskA,
      title: "Alpha renamed",
      priority: "urgent",
      percent_done: 75,
      due_date: "2026-09-01T10:00",
      labels: [],
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ title: "Alpha renamed", priority: "urgent", percent_done: 75 });
    expect(r.json.due_date).toBe("2026-09-01T10:00:00+02:00");
    expect(r.json.labels).toEqual([]);

    const cleared = await call("vikunja_update_task", { id: taskA, due_date: "", labels: [labelTitle] });
    expect(cleared.json.due_date).toBeNull();
    expect(cleared.json.labels).toHaveLength(1);

    // A recurring task re-opens when completed, so switch recurrence off first.
    const norepeat = await call("vikunja_update_task", { id: taskA, repeat_every: 0 });
    expect(norepeat.json.repeat).toBeUndefined();
    const done = await call("vikunja_update_task", { id: taskA, done: true });
    expect(done.json.done).toBe(true);
    expect(done.json.next[0]).toContain("marked done");
    const undone = await call("vikunja_update_task", { id: taskA, done: false });
    expect(undone.json.done).toBe(false);
  });

  it("bulk-updates tasks and duplicates one", async () => {
    const r = await call("vikunja_bulk_update_tasks", {
      task_ids: [taskA, taskB],
      updates: { priority: "low", percent_done: 10, due_date: "2026-10-10" },
    });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ updated: 2 });
    const check = await call("vikunja_list_tasks", { filters: { project_id: projectId }, sort_by: "id" });
    for (const t of check.json.tasks) {
      expect(t).toMatchObject({ priority: "low", percent_done: 10 });
      expect(t.due_date).toBe("2026-10-10T23:59:00+02:00");
    }

    const dup = await call("vikunja_duplicate_task", { id: taskB });
    expect(dup.isError, dup.text).toBe(false);
    expect(dup.json.id).not.toBe(taskB);
    const copy = await call("vikunja_delete_task", { id: dup.json.id, confirm: true });
    expect(copy.isError, copy.text).toBe(false);
  });

  it("deletes with confirmation only, and reports 404 afterwards", async () => {
    const refused = await call("vikunja_delete_task", { id: taskB, confirm: false });
    expect(refused.isError).toBe(true);
    const del = await call("vikunja_delete_task", { id: taskB, confirm: true });
    expect(del.isError, del.text).toBe(false);
    const gone = await call("vikunja_get_task", { id: taskB });
    expect(gone.isError).toBe(true);
    expect(gone.json.code).toBe("http_404");
    expect(gone.json.next.join(" ")).toContain("vikunja_list_tasks");
  });

  it("creates in the default project when none is given, then removes the task", async () => {
    const r = await call("vikunja_create_task", { title: `inbox probe ${stamp}` });
    expect(r.isError, r.text).toBe(false);
    expect(r.json.next.join(" ")).toContain("default project");
    await call("vikunja_delete_task", { id: r.json.id, confirm: true });
  });

  it("nests and archives projects, then deletes label and project", async () => {
    const child = await call("vikunja_create_project", { title: `${projectTitle}-child`, parent_project_id: projectId, is_archived: true });
    expect(child.isError, child.text).toBe(false);
    expect(child.json).toMatchObject({ parent_project_id: projectId, is_archived: true });
    const archived = await call("vikunja_list_projects", { filters: { is_archived: true, search: projectTitle } });
    expect(archived.json.projects.map((p: any) => p.id)).toContain(child.json.id);

    const refused = await call("vikunja_delete_project", { id: child.json.id, confirm: false });
    expect(refused.isError).toBe(true);
    const del = await call("vikunja_delete_project", { id: child.json.id, confirm: true });
    expect(del.isError, del.text).toBe(false);

    const lbl = await call("vikunja_manage_label", { action: "delete", id: labelId });
    expect(lbl.isError, lbl.text).toBe(false);
    labelId = 0;
  });
});
