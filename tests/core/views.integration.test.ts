/**
 * View builders against a live Vikunja, for issues found in review:
 * one task number everywhere, the sprint on a project board, include_done on boards,
 * end dates counted as deadlines, and the backlog limited to a project.
 *   RUN_INTEGRATION=1 VIKUNJA_URL=... VIKUNJA_TOKEN=... npx vitest run tests/core/views.integration.test.ts
 * Needs a current sprint in that Vikunja (scripts/seed-demo.ts creates one).
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBoard, buildDashboard, buildList, buildSprint } from "../../src/server/apps/builders.js";
import { addDays, dayIn } from "../../src/server/domain/dates.js";
import { registerSprintTools } from "../../src/server/tools/sprints.js";
import { VikunjaClient } from "../../src/server/vikunja/client.js";
import { captureTools, testConfig } from "./harness.js";

const enabled = process.env.RUN_INTEGRATION === "1";
const url = (process.env.VIKUNJA_URL ?? "").replace(/\/+$/, "");
const token = process.env.VIKUNJA_TOKEN ?? "";

describe.skipIf(!enabled)("views against a live Vikunja", () => {
  const tz = "Europe/Warsaw";
  const config = testConfig({ vikunjaUrl: url, vikunjaToken: token, timezone: tz });
  const client = new VikunjaClient(url, token);
  const ctx = { client, config };
  const { call } = captureTools(client, config);
  let sprintTool: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>;
  const stamp = Date.now().toString(36);
  let projectId = 0;
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    const fake = { registerTool: (_n: string, _c: unknown, cb: typeof sprintTool) => void (sprintTool = cb) } as unknown as McpServer;
    registerSprintTools(fake, ctx);
    projectId = (await call("vikunja_create_project", { title: `views-it-${stamp}` })).json.id;
    const today = dayIn(tz);
    for (const [key, extra] of [
      ["ends", { end_date: addDays(today, 3), start_date: today }],
      ["plain", {}],
      ["done", { done: true }],
    ] as const) {
      const r = await call("vikunja_create_task", { title: `views ${key} ${stamp}`, project_id: projectId, ...extra });
      expect(r.isError, r.text).toBe(false);
      ids[key] = r.json.id;
      ids[`${key}Identifier`] = r.json.identifier;
    }
    if (!(await client.getTask(ids.done)).done) await call("vikunja_update_task", { id: ids.done, done: true });
    const added = await sprintTool({ action: "add_tasks", sprint: "current", task_ids: [ids.ends, ids.plain] });
    expect(added.isError, added.content[0].text).toBeFalsy();
  }, 60_000);

  afterAll(async () => {
    if (projectId) await client.deleteProject(projectId).catch(() => undefined);
  });

  it("uses the global task id as the identifier in tools and views", async () => {
    expect(ids.endsIdentifier).toBe(`#${ids.ends}`);
    const listed = await call("vikunja_get_task", { id: ids.ends });
    expect(listed.json.identifier).toBe(`#${ids.ends}`);
    const { view } = await buildList(ctx, { project: projectId, include_done: true });
    const card = view.groups.flatMap((g) => g.tasks).find((c) => c.id === ids.ends);
    expect(card?.identifier).toBe(`#${ids.ends}`);
  });

  it("shows the sprint on a project board whose cards are in it", async () => {
    const { view, summary } = await buildBoard(ctx, { project: projectId });
    expect(view.sprint?.state).toBe("active");
    expect(summary).toContain(`Sprint: ${view.sprint!.name}`);
    const cards = view.columns.flatMap((c) => c.tasks);
    expect(cards.find((c) => c.id === ids.ends)?.sprintId).toBe(view.sprint!.id);
  });

  it("project + sprint shows only that sprint's cards", async () => {
    const { view } = await buildBoard(ctx, { project: projectId, sprint: "current", include_done: false });
    const cardIds = view.columns.flatMap((c) => c.tasks.map((t) => t.id)).sort();
    expect(cardIds).toEqual([ids.ends, ids.plain].sort());
  });

  it("include_done on the board", async () => {
    const all = (await buildBoard(ctx, { project: projectId })).view.columns.flatMap((c) => c.tasks.map((t) => t.id));
    expect(all).toContain(ids.done);
    const open = await buildBoard(ctx, { project: projectId, include_done: false });
    expect(open.view.columns.flatMap((c) => c.tasks.map((t) => t.id))).not.toContain(ids.done);
    expect(open.view.source.args).toMatchObject({ include_done: false });
  });

  it("counts a task that only has an end date in the next 7 days", async () => {
    const { view, summary } = await buildDashboard(ctx);
    expect(view.upcoming.map((c) => c.id)).toContain(ids.ends);
    expect(summary).toMatch(new RegExp(`#${ids.ends} [^\\n]*ends ${addDays(dayIn(tz), 3)}`));
  });

  it("limits the planner backlog to one project", async () => {
    const created = await call("vikunja_create_task", { title: `views backlog ${stamp}`, project_id: projectId });
    expect(created.isError, created.text).toBe(false);
    const backlogTask = created.json.id;
    const all = await buildSprint(ctx, {});
    const scoped = await buildSprint(ctx, { project: projectId });
    expect(scoped.view.backlog.map((c) => c.id)).toEqual([backlogTask]);
    expect(all.view.backlogTotal).toBeGreaterThan(scoped.view.backlogTotal);
    expect(scoped.view.source.args).toMatchObject({ project: projectId });
  });
});
