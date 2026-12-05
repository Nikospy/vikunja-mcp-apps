import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import type { VikunjaClient } from "../../vikunja/client.js";
import { RELATION_KINDS } from "../../vikunja/mappers.js";
import { ok } from "../respond.js";
import { FILTER_SYNTAX, guard, labelView, projectView } from "./helpers.js";

const SECTIONS = ["projects", "labels", "priorities", "statistics", "reference"] as const;

/** Task counts are three HTTP calls; a short cache keeps repeated metadata calls cheap. */
const STATS_TTL_MS = 30_000;
const statsCache = new WeakMap<VikunjaClient, { at: number; value: { open: number | null; done: number | null; overdue: number | null } }>();

async function taskStats(client: VikunjaClient, timezone: string) {
  const hit = statsCache.get(client);
  if (hit && Date.now() - hit.at < STATS_TTL_MS) return hit.value;
  const count = (filter: string) => client.countTasks(filter, timezone).catch(() => null);
  const [open, done, overdue] = await Promise.all([
    count("done = false"),
    count("done = true"),
    count("done = false && due_date > '0001-01-02' && due_date < now"),
  ]);
  const value = { open, done, overdue };
  statsCache.set(client, { at: Date.now(), value });
  return value;
}

export function registerWorkspaceTools(server: McpServer, ctx: ToolContext): void {
  const { client, config } = ctx;

  server.registerTool(
    "vikunja_workspace_metadata",
    {
      title: "Workspace metadata",
      description: `Discover everything needed to work with this Vikunja: projects, labels, the priority scale, counts and syntax reference.
Use this tool at the START of a session, and again whenever you need to turn a project or label name into an id.
Returns:
  - projects (id, title, identifier when set)
  - labels (id, title, color)
  - priorities: the real 0-5 scale with names
  - statistics: open / done / overdue task counts, computed server-side
  - reference: filter-language syntax, relation kinds, repeat modes, date rules
  - quickLookup: name to id maps
Cheap to call: projects and labels are cached for a minute and counts for 30 seconds.`,
      inputSchema: z.object({
        include: z
          .array(z.enum(SECTIONS))
          .optional()
          .describe("What to fetch. Default: all five."),
        project_limit: z.number().int().min(1).max(100).optional().describe("Max projects to return. Default 50."),
        label_limit: z.number().int().min(1).max(200).optional().describe("Max labels to return. Default 100."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ include = [...SECTIONS], project_limit = 50, label_limit = 100 }) =>
      guard(
        "vikunja_workspace_metadata",
        { default: ["Verify VIKUNJA_URL and the API token. Try vikunja_list_projects for a smaller request."] },
        async () => {
          const result: Record<string, unknown> = {};
          let projects: ReturnType<typeof projectView>[] | undefined;
          let labels: ReturnType<typeof labelView>[] | undefined;

          if (include.includes("projects")) {
            const all = await client.getProjects(true);
            projects = all.slice(0, project_limit).map(projectView);
            result.projects = projects;
            if (all.length > projects.length) result.projects_truncated = `Showing ${projects.length} of ${all.length}.`;
          }

          if (include.includes("labels")) {
            try {
              const all = await client.getLabels(true);
              labels = all.slice(0, label_limit).map(labelView);
              result.labels = labels;
              if (all.length > labels.length) result.labels_truncated = `Showing ${labels.length} of ${all.length}.`;
            } catch {
              labels = [];
              result.labels = [];
              result.labels_warning = "Labels could not be loaded; the token may lack label access.";
            }
          }

          if (include.includes("priorities")) {
            result.priorities = [
              { value: 0, name: "unset" },
              { value: 1, name: "low" },
              { value: 2, name: "medium" },
              { value: 3, name: "high" },
              { value: 4, name: "urgent" },
              { value: 5, name: "do_now" },
            ];
          }

          if (include.includes("statistics")) {
            const stats = await taskStats(client, config.timezone);
            result.statistics = {
              openTasks: stats.open,
              doneTasks: stats.done,
              overdueTasks: stats.overdue,
              totalProjects: projects?.length ?? null,
              totalLabels: labels?.length ?? null,
            };
          }

          if (include.includes("reference")) {
            result.reference = {
              timezone: config.timezone,
              dates:
                "Dates are shown and accepted in the server timezone. YYYY-MM-DD means end of that day for due/end dates and 00:00 for start dates.",
              filterSyntax: FILTER_SYNTAX,
              relationKinds: RELATION_KINDS,
              repeatModes: [
                { name: "default", meaning: "repeats every repeat_every interval" },
                { name: "monthly", meaning: "repeats monthly, ignores repeat_every" },
                { name: "from_current_date", meaning: "counts from completion, not from the old date" },
              ],
              percentDone: "Passed and returned as 0-100 (the API stores 0-1; conversion is automatic).",
            };
          }

          const quickLookup: Record<string, Record<string, number>> = {};
          if (projects) {
            quickLookup.projectIdByName = Object.fromEntries(projects.map((p) => [p.title.toLowerCase(), p.id]));
            quickLookup.projectIdByIdentifier = Object.fromEntries(
              projects.filter((p) => p.identifier).map((p) => [p.identifier!.toLowerCase(), p.id]),
            );
          }
          if (labels) quickLookup.labelIdByName = Object.fromEntries(labels.map((l) => [l.title.toLowerCase(), l.id]));
          result.quickLookup = quickLookup;

          return ok(result, [
            "Use quickLookup.projectIdByName to map a project title to its id.",
            "vikunja_list_tasks with filters.project_id lists the tasks of one project.",
            "vikunja_create_task accepts project_name and label names; they are resolved for you.",
            "Priority is 0-5 (unset, low, medium, high, urgent, do_now). Omit it to leave a task unprioritised.",
          ]);
        },
      ),
  );
}
