/**
 * MCP Apps: the show_* tools that open interactive views, the app-only tools the views call,
 * and the single HTML resource every view renders in.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RESOURCE_MIME_TYPE, registerAppResource, registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { ToolContext } from "../context.js";
import { fail, failFrom } from "../tools/respond.js";
import { buildBoard, buildDashboard, buildList, buildSprint, buildTimeline, type Built, ViewInputError } from "./builders.js";

export const UI_URI = "ui://vikunja/app.html";

const here = dirname(fileURLToPath(import.meta.url));

/** The bundled single-file UI. Built by `npm run build:ui` into dist/ui/app.html. */
export function loadUiHtml(): string {
  // Same relative path from src/server/apps (tsx) and dist/server/apps (built or installed package).
  // Never src/ui/app.html: that is the unbuilt Vite entry.
  const file = resolve(here, "../../../dist/ui/app.html");
  if (existsSync(file)) return readFileSync(file, "utf8");
  return `<!doctype html><html><body style="font-family:system-ui;padding:16px">The view bundle is missing. Run <code>npm run build:ui</code>.</body></html>`;
}

/**
 * The host-specific sandbox origin for the view. Claude derives it from the server URL;
 * set UI_DOMAIN to override (e.g. for ChatGPT).
 */
function uiDomain(ctx: ToolContext): string | undefined {
  if (process.env.UI_DOMAIN) return process.env.UI_DOMAIN;
  if (!ctx.config.publicUrl) return undefined;
  const hash = createHash("sha256").update(ctx.config.publicUrl).digest("hex").slice(0, 32);
  return `${hash}.claudemcpcontent.com`;
}

const ref = z.union([z.number().int(), z.string().min(1)]);

async function render<T extends object>(build: () => Promise<Built<T>>) {
  try {
    const { view, summary } = await build();
    return { content: [{ type: "text" as const, text: summary }], structuredContent: view as Record<string, unknown> };
  } catch (err) {
    if (err instanceof ViewInputError) return fail(err.message, err.next);
    return failFrom(err, "Could not load the view");
  }
}

const VIEW_META = { ui: { resourceUri: UI_URI } };
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

export function registerApps(server: McpServer, ctx: ToolContext, html: string = loadUiHtml()) {
  const domain = uiDomain(ctx);

  registerAppResource(server, "Vikunja views", UI_URI, { mimeType: RESOURCE_MIME_TYPE, description: "Interactive Vikunja views: dashboard, board, timeline, sprint planner, grouped list." }, async () => ({
    contents: [
      {
        uri: UI_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: html,
        _meta: { ui: { prefersBorder: false, ...(domain ? { domain } : {}) } },
      },
    ],
  }));

  registerAppTool(
    server,
    "vikunja_show_dashboard",
    {
      title: "Show dashboard",
      description: `Open an interactive overview of the user's work: overdue, due today, next 7 days, in progress, per-project load and the current sprint's burndown.
Use when the user asks what is going on, what to focus on, or for a status overview. The text result summarizes the same data for you.`,
      inputSchema: z.object({}),
      annotations: READ_ONLY,
      _meta: VIEW_META,
    },
    async () => render(() => buildDashboard(ctx)),
  );

  registerAppTool(
    server,
    "vikunja_show_board",
    {
      title: "Show kanban board",
      description: `Open an interactive kanban board. The user can drag cards between columns, which moves the task in Vikunja.
- project: board of one project (its own kanban buckets). Shows the sprint its cards are in.
- sprint: board of a sprint across projects ("current" by default; id or name). Buckets with the same name are merged, every project's done bucket forms one Done column.
- project + sprint: only that sprint's cards in the project.
- filter: board for any Vikunja filter, e.g. "priority >= 4". Combines with project or sprint.
With no arguments shows the current sprint, or all open work if there is none.
Done column: the 30 most recently finished tasks by default; include_done=false hides done tasks, include_done=true shows all of them.`,
      inputSchema: z.object({
        project: ref.optional().describe("Project id or name."),
        sprint: ref.optional().describe('Sprint id or name, or "current" / "next" / "previous".'),
        filter: z.string().optional().describe("Vikunja filter query."),
        include_done: z.boolean().optional().describe("false: open tasks only. true: every done task. Default: the 30 most recently done."),
      }),
      annotations: READ_ONLY,
      _meta: VIEW_META,
    },
    async (args) => render(() => buildBoard(ctx, args)),
  );

  registerAppTool(
    server,
    "vikunja_show_timeline",
    {
      title: "Show timeline (Gantt)",
      description: `Open an interactive Gantt chart: tasks as bars from start to end date (due date only = milestone), dependency arrows from "precedes"/"blocking" relations, sprint bands, and open tasks without dates beside it.
The user can drag bars to move or resize them, which updates the dates in Vikunja. Use for planning, waterfall/phase plans, deadlines and dependency questions.
Scope with project (includes sub-projects), sprint, or filter. Done tasks from the last 14 days are included unless include_done is set.`,
      inputSchema: z.object({
        project: ref.optional().describe("Project id or name (sub-projects included)."),
        sprint: ref.optional().describe('Sprint id or name, or "current".'),
        filter: z.string().optional().describe("Vikunja filter query."),
        from: z.string().optional().describe("First day shown, YYYY-MM-DD. Default: fitted to the tasks."),
        to: z.string().optional().describe("Last day shown, YYYY-MM-DD."),
        include_done: z.boolean().optional().describe("Include all done tasks, not only the last 14 days."),
      }),
      annotations: READ_ONLY,
      _meta: VIEW_META,
    },
    async (args) => render(() => buildTimeline(ctx, args)),
  );

  registerAppTool(
    server,
    "vikunja_show_sprint",
    {
      title: "Show sprint planner",
      description: `Open the sprint planner: sprint goal, dates, progress and burndown, the sprint board, and the backlog (open tasks in no sprint) to drag into the sprint.
Use for sprint planning, reviews and stand-ups. Defaults to the current sprint. When no sprint exists the view offers to start one.
The backlog covers every project; pass project to limit it to one project (the user can also filter it in the view).
Sprints are managed with vikunja_manage_sprint.`,
      inputSchema: z.object({
        sprint: ref.optional().describe('Sprint id or name, or "current" / "next" / "previous".'),
        project: ref.optional().describe("Limit the backlog to this project (sub-projects included)."),
      }),
      annotations: READ_ONLY,
      _meta: VIEW_META,
    },
    async (args) => render(() => buildSprint(ctx, args)),
  );

  registerAppTool(
    server,
    "vikunja_show_tasks",
    {
      title: "Show grouped task list",
      description: `Open an interactive task list grouped by project, label, priority, status, assignee, due date or sprint. The user can tick tasks done and open details.
Use when the user wants tasks sorted, categorized or reviewed ("show my tasks by priority", "what is in project X").
Open tasks only unless include_done is set. Up to 500 tasks.`,
      inputSchema: z.object({
        project: ref.optional().describe("Project id or name (sub-projects included)."),
        sprint: ref.optional().describe("Sprint id or name."),
        filter: z.string().optional().describe("Vikunja filter query, e.g. \"labels in 3 && priority >= 3\"."),
        search: z.string().optional().describe("Full-text search in titles and descriptions."),
        group_by: z.enum(["project", "label", "priority", "status", "assignee", "due", "sprint"]).optional().describe("Default: status inside a project, otherwise project."),
        include_done: z.boolean().optional(),
      }),
      annotations: READ_ONLY,
      _meta: VIEW_META,
    },
    async (args) => render(() => buildList(ctx, args)),
  );

  // ----- app-only tools: called by the views, hidden from the model -----

  registerAppTool(
    server,
    "vikunja_ui_move_task",
    {
      title: "Move task on board",
      description: "Moves a task into a kanban bucket and optionally sets its position. Used by the board views.",
      inputSchema: z.object({
        task_id: z.number().int(),
        project_id: z.number().int(),
        view_id: z.number().int(),
        bucket_id: z.number().int(),
        position: z.number().optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI_URI, visibility: ["app"] } },
    },
    async ({ task_id, project_id, view_id, bucket_id, position }) => {
      try {
        await ctx.client.moveTaskToBucket(project_id, view_id, bucket_id, task_id);
        if (position !== undefined) await ctx.client.setTaskPosition(task_id, view_id, position);
        const task = await ctx.client.getTask(task_id);
        return {
          content: [{ type: "text" as const, text: `Moved task #${task_id} to bucket ${bucket_id}.` }],
          structuredContent: { id: task.id, done: task.done, bucket_id },
        };
      } catch (err) {
        return failFrom(err, `Could not move task #${task_id}`);
      }
    },
  );
}
