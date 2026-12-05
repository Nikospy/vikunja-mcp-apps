import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import type { TaskInput } from "../../vikunja/client.js";
import type { VTask } from "../../vikunja/types.js";
import { fail, ok } from "../respond.js";
import {
  buildFilterExpression,
  commentView,
  defaultProjectId,
  guard,
  hexColorSchema,
  idSchema,
  normalizeTaskDates,
  prioritySchema,
  resolveLabels,
  resolveProject,
  taskFields,
  taskView,
} from "./helpers.js";

const SORT_FIELDS = [
  "id",
  "title",
  "due_date",
  "start_date",
  "end_date",
  "priority",
  "percent_done",
  "done",
  "created",
  "updated",
  "position",
] as const;

const EXPAND_FIELDS = ["subtasks", "buckets", "reactions", "comments", "comment_count", "time_entries_count", "is_unread"] as const;

const hasFields = (obj: object) => Object.values(obj).some((v) => v !== undefined);

export function registerTaskTools(server: McpServer, ctx: ToolContext): void {
  const { client, config } = ctx;
  const tz = config.timezone;

  // ---------------------------------------------------------------- list
  server.registerTool(
    "vikunja_list_tasks",
    {
      title: "List tasks",
      description: `List tasks across all projects (or one project) with server-side filtering, sorting and pagination.
Filters compose with AND. Prefer the structured filters; drop to filters.raw_filter only for expressions they cannot express (OR, nested conditions, title/description "like").
Raw filter syntax: fields done, priority (0-5), due_date, start_date, end_date, percent_done (0-1), labels (ids), assignees (usernames), project. Operators =, !=, >, >=, <, <=, like, in; combine with && and ||. Dates are quoted 'YYYY-MM-DD' or relative: now, now-7d, now/d, now/w+1w.
Examples: "done = false && (priority >= 4 || due_date < now)" | "labels in 4, 7".
Free-text search uses filters.search (title and description).
Pagination: filters.limit and filters.page; the response says whether more pages exist.
Returns a curated view per task; call vikunja_get_task for comments and relations.`,
      inputSchema: z.object({
        filters: z
          .object({
            project_id: idSchema.optional().describe("Restrict to one project."),
            done: z.boolean().optional().describe("true = only completed, false = only open, omit = both."),
            priority: prioritySchema.optional(),
            priority_min: prioritySchema.optional().describe('Lower bound, inclusive. E.g. "high" finds high, urgent and do_now.'),
            priority_max: prioritySchema.optional().describe("Upper bound, inclusive."),
            assignee_id: idSchema
              .optional()
              .describe("Numeric user id. Applied after the page is fetched, so prefer filters.assignees (usernames)."),
            assignees: z.array(z.string()).optional().describe("Usernames. Matches tasks assigned to ANY of them (server-side)."),
            search: z.string().max(100).optional().describe("Case-insensitive full-text search on title and description."),
            due_date_from: z
              .string()
              .optional()
              .describe('Inclusive lower bound on due_date. ISO date or relative ("now", "now-7d", "now/w").'),
            due_date_to: z.string().optional().describe("Inclusive upper bound on due_date. ISO date or relative."),
            start_date_from: z.string().optional().describe("Inclusive lower bound on start_date."),
            start_date_to: z.string().optional().describe("Inclusive upper bound on start_date."),
            labels: z
              .array(z.string())
              .optional()
              .describe("Label NAMES. Matches tasks carrying ANY of them. Resolved to ids for you."),
            percent_done_min: z.number().min(0).max(100).optional().describe("Minimum progress in percent."),
            percent_done_max: z.number().min(0).max(100).optional().describe("Maximum progress in percent."),
            raw_filter: z
              .string()
              .max(500)
              .optional()
              .describe('Escape hatch: a Vikunja filter expression, e.g. "done = false && (priority >= 4 || due_date < now)". Combined with the other filters using &&.'),
            include_nulls: z
              .boolean()
              .optional()
              .describe("Also return tasks whose filtered field is null (e.g. tasks without a due date)."),
            limit: z.number().int().min(1).max(200).optional().describe("Page size. Default 50."),
            page: z.number().int().min(1).optional().describe("1-based page number. Preferred over offset."),
            offset: z.number().int().min(0).optional().describe("Legacy pagination; converted to a page number."),
          })
          .optional()
          .describe("Optional filters narrowing the result."),
        sort_by: z.enum(SORT_FIELDS).optional().describe("Field to sort by. Server-side."),
        order_by: z.enum(["asc", "desc"]).optional().describe("Sort direction. Default asc."),
        expand: z.array(z.enum(EXPAND_FIELDS)).optional().describe("Embed extra, more expensive data per task."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ filters = {}, sort_by, order_by, expand }) =>
      guard(
        "vikunja_list_tasks",
        {
          400: [
            "filters.raw_filter is probably malformed, or a date is not quoted. Syntax reference: vikunja_workspace_metadata with include=[\"reference\"].",
          ],
          404: ["filters.project_id does not exist. See vikunja_list_projects."],
        },
        async () => {
          let labelIds: number[] = [];
          let labelWarning: string | undefined;
          if (filters.labels?.length) {
            const resolved = await resolveLabels(client, filters.labels);
            labelIds = resolved.ids;
            labelWarning = resolved.warning;
            if (labelIds.length === 0) {
              return ok({ count: 0, total: 0, tasks: [] }, [
                labelWarning ?? "None of the given label names exist.",
                "Call vikunja_workspace_metadata to list existing labels.",
              ]);
            }
          }

          const filter = buildFilterExpression(filters, labelIds);
          const perPage = filters.limit ?? 50;
          const page = filters.page ?? Math.floor((filters.offset ?? 0) / perPage) + 1;

          const [envelope, frontendUrl] = await Promise.all([
            client.getTasks({
              project_id: filters.project_id,
              filter: filter ?? undefined,
              search: filters.search,
              sort_by: sort_by ? [sort_by] : undefined,
              order_by: sort_by ? [order_by ?? "asc"] : undefined,
              expand,
              filter_include_nulls: filters.include_nulls,
              filter_timezone: tz,
              page,
              per_page: perPage,
            }),
            client.frontendUrl(),
          ]);

          let tasks = envelope.items;
          if (filters.assignee_id !== undefined) {
            tasks = tasks.filter((t) => (t.assignees ?? []).some((a) => a.id === filters.assignee_id));
          }

          const next: string[] = [];
          if (envelope.total === 0) {
            next.push("No tasks matched. Loosen the filters, or run vikunja_workspace_metadata to confirm projects and labels exist.");
          } else if (page < envelope.total_pages) {
            next.push(`Showing page ${page} of ${envelope.total_pages}. Call again with filters.page=${page + 1} for more.`);
          } else {
            next.push(`Showing all ${envelope.total} match(es). Use vikunja_get_task for full detail or vikunja_update_task to modify.`);
          }
          if (envelope.per_page && envelope.per_page < perPage) {
            next.push(`The server caps the page size at ${envelope.per_page}; use filters.page to read further.`);
          }
          if (filters.assignee_id !== undefined) {
            next.push("filters.assignee_id only filters the fetched page. Use filters.assignees (usernames) for a complete result.");
          }
          if (labelWarning) next.push(labelWarning);
          if (filter) next.push(`Server-side filter applied: ${filter}`);

          return ok(
            {
              count: tasks.length,
              total: envelope.total,
              page,
              per_page: envelope.per_page,
              total_pages: envelope.total_pages,
              tasks: tasks.map((t) => taskView(t, ctx, frontendUrl)),
            },
            next,
          );
        },
      ),
  );

  // ----------------------------------------------------------------- get
  server.registerTool(
    "vikunja_get_task",
    {
      title: "Get task",
      description: `Fetch ONE task with full detail: all dates, priority, progress, labels, assignees, recurrence, reminders, relations and (by default) its comment thread.
Use this before editing a task you did not just create; it shows exactly what is currently set.`,
      inputSchema: z.object({
        id: idSchema.describe("Task id."),
        include_comments: z.boolean().optional().describe("Fetch the comment thread too. Default true."),
        include_relations: z.boolean().optional().describe("Include related tasks. Default true."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, include_comments = true, include_relations = true }) =>
      guard(
        "vikunja_get_task",
        { 404: ["The task id does not exist or is not visible to this token. Find it via vikunja_list_tasks (filters.search)."] },
        async () => {
          const [task, frontendUrl] = await Promise.all([
            client.getTask(id, include_comments ? ["subtasks", "comment_count"] : ["subtasks"]),
            client.frontendUrl(),
          ]);
          const view: Record<string, unknown> = taskView(task, ctx, frontendUrl);
          if (!include_relations) delete view.related_tasks;

          if (include_comments) {
            try {
              view.comments = (await client.getComments(id)).map((c) => commentView(c, tz));
            } catch {
              view.comments_warning = "Comments could not be loaded.";
            }
          }
          return ok(view, [
            `Use vikunja_update_task with id=${id} to modify it.`,
            "Add a comment with vikunja_add_comment, or link tasks with vikunja_link_tasks.",
          ]);
        },
      ),
  );

  // -------------------------------------------------------------- create
  server.registerTool(
    "vikunja_create_task",
    {
      title: "Create task",
      description: `Create a new Vikunja task.
  - Use project_name instead of project_id when you only know the name; it is resolved by exact title, identifier or unique partial match (ambiguous names return the candidates). With neither, the task goes to the user's default project.
  - Use label NAMES in labels; they are resolved to ids. Unknown names produce a warning instead of failing.
  - Priority is 0-5 (unset/low/medium/high/urgent/do_now). OMIT it unless the user actually expressed urgency.
  - percent_done is 0-100.
  - Dates: YYYY-MM-DD (due/end dates mean end of that day), YYYY-MM-DDTHH:mm (server timezone) or full RFC3339.
  - repeat_every accepts "1d", "2w" or seconds and makes the task recurring.
On success returns the new task's id so you can chain follow-up calls.`,
      inputSchema: z.object({
        title: z.string().min(1).max(250).describe("Task title. Required."),
        project_id: idSchema.optional().describe("Project id. Pass this OR project_name, not both."),
        project_name: z.string().optional().describe("Project name or identifier (case-insensitive). Resolved for you."),
        ...taskFields,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ project_id, project_name, labels, ...rest }) =>
      guard(
        "vikunja_create_task",
        {
          400: ["Check date formats (YYYY-MM-DD or RFC3339) and that colors are 6-digit hex."],
          404: ["The project_id does not exist. See vikunja_list_projects."],
          403: ["The token cannot write to that project."],
        },
        async () => {
          if (project_id !== undefined && project_name !== undefined) {
            return fail("Pass either project_id or project_name, not both.", ["Drop one of the two and call again."]);
          }
          const next: string[] = [];
          let projectId = project_id;
          if (projectId === undefined && project_name !== undefined) {
            projectId = (await resolveProject(client, project_name)).id;
          }
          if (projectId === undefined) {
            projectId = (await defaultProjectId(client)) ?? undefined;
            if (projectId === undefined) {
              return fail("No project given and the default project could not be determined.", [
                "Pass project_id or project_name. List projects with vikunja_list_projects.",
              ]);
            }
            next.push(`No project given; the task went to your default project (id ${projectId}).`);
          }

          const input: TaskInput = normalizeTaskDates(rest, tz);
          if (labels?.length) {
            const resolved = await resolveLabels(client, labels);
            if (resolved.ids.length) input.label_ids = resolved.ids;
            if (resolved.warning) next.push(resolved.warning);
          }

          const [task, frontendUrl] = await Promise.all([client.createTask(projectId, input), client.frontendUrl()]);
          next.unshift(`Task id ${task.id} created. Use vikunja_update_task with id=${task.id} to modify it.`);
          if (rest.priority === undefined) next.push("Priority left unset. Set it explicitly if this task should be ranked.");
          return ok(taskView(task, ctx, frontendUrl), next);
        },
      ),
  );

  // -------------------------------------------------------------- update
  server.registerTool(
    "vikunja_update_task",
    {
      title: "Update task",
      description: `Partially update an existing task. Requires id plus at least one field.
Only the fields you pass are written; everything else is left untouched.
Use done=true to complete a task (do NOT use vikunja_delete_task for that).
Passing labels REPLACES the label set; pass [] to clear it. Passing assignee_ids replaces the assignee list.
Dates accept the same formats as in vikunja_create_task; an empty string clears a date.`,
      inputSchema: z.object({
        id: idSchema.describe("Task id. Required."),
        title: z.string().min(1).max(250).optional().describe("New title."),
        project_id: idSchema.optional().describe("Move task to a different project."),
        done: z.boolean().optional().describe("true marks the task completed (recommended over deletion)."),
        ...taskFields,
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ id, labels, ...rest }) =>
      guard(
        "vikunja_update_task",
        {
          404: ["Verify the task id via vikunja_list_tasks. If project_id was set, check that project exists too."],
          400: ["Check field types and date formats."],
        },
        async () => {
          const next: string[] = [];
          const input: TaskInput = normalizeTaskDates(rest, tz);

          if (labels !== undefined) {
            if (labels.length === 0) input.label_ids = [];
            else {
              const resolved = await resolveLabels(client, labels);
              if (resolved.ids.length) input.label_ids = resolved.ids;
              if (resolved.warning) {
                next.push(resolved.warning);
                if (!resolved.ids.length) next.push("Labels were left unchanged because none of the names resolved.");
              }
            }
          }
          if (!hasFields(input)) {
            return fail("Nothing to update: pass at least one field besides id.", [
              ...next,
              `Fields: title, done, project_id, description, due_date, start_date, end_date, priority, percent_done, labels, assignee_ids, repeat_every, repeat_mode, reminders, color, is_favorite.`,
            ]);
          }

          const [task, frontendUrl] = await Promise.all([client.updateTask(id, input), client.frontendUrl()]);
          next.unshift(
            rest.done === true
              ? "Task marked done. To revert use vikunja_update_task with done=false."
              : "Task updated. Only the fields you passed were changed.",
          );
          return ok(taskView(task, ctx, frontendUrl), next);
        },
      ),
  );

  // -------------------------------------------------------------- delete
  server.registerTool(
    "vikunja_delete_task",
    {
      title: "Delete task",
      description: `IRREVERSIBLE: permanently deletes a task. Requires confirm=true; ask the user before setting it.
For "I am done with this" use vikunja_update_task with done=true instead; it preserves history.`,
      inputSchema: z.object({
        id: idSchema.describe("Task id to delete."),
        confirm: z.boolean().describe("Must be true to actually delete."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, confirm }) =>
      guard(
        "vikunja_delete_task",
        { 404: ["The task is already gone."], 403: ["The token cannot delete tasks in this project."] },
        async () => {
          if (confirm !== true) {
            return fail("Deletion not confirmed. This permanently deletes the task.", [
              `If the user really wants this, call again with id=${id} and confirm=true.`,
              `To just finish the task, use vikunja_update_task with id=${id} and done=true.`,
            ]);
          }
          await client.deleteTask(id);
          return ok({ id, deleted: true }, ["To mark a task done instead of deleting it, use vikunja_update_task with done=true; it keeps history."]);
        },
      ),
  );

  // ---------------------------------------------------------------- bulk
  server.registerTool(
    "vikunja_bulk_update_tasks",
    {
      title: "Bulk update tasks",
      description: `Apply the SAME change to many tasks in one call, e.g. close a batch, push deadlines, move tasks between projects.
Far cheaper than looping vikunja_update_task. Only the fields present in updates are written.
Dates accept the same formats as in vikunja_create_task.
Note: labels and assignees are not supported here; use vikunja_update_task for those.`,
      inputSchema: z.object({
        task_ids: z.array(idSchema).min(1).max(100).describe("Ids of tasks to update. Requires write access to every project involved."),
        updates: z
          .object({
            done: z.boolean().optional().describe("Mark all as done or not done."),
            priority: prioritySchema.optional(),
            due_date: z.string().optional().describe("New due date (YYYY-MM-DD, local date-time or RFC3339). Empty string clears."),
            start_date: z.string().optional().describe("New start date."),
            end_date: z.string().optional().describe("New end date."),
            percent_done: z.number().min(0).max(100).optional().describe("Progress in percent."),
            project_id: idSchema.optional().describe("Move all tasks to this project."),
            color: hexColorSchema.optional().describe("Task color."),
          })
          .describe("Fields to set on all listed tasks."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ task_ids, updates }) =>
      guard(
        "vikunja_bulk_update_tasks",
        {
          403: ["Bulk update needs write access to every project involved. One of the tasks is out of reach; update them individually."],
          404: ["One of the task ids or the target project does not exist. Check them with vikunja_list_tasks."],
        },
        async () => {
          if (!hasFields(updates)) {
            return fail("updates is empty: give at least one field to change.", [
              "Fields: done, priority, due_date, start_date, end_date, percent_done, project_id, color.",
            ]);
          }
          const ids = [...new Set(task_ids)];
          const result = await client.bulkUpdateTasks(ids, normalizeTaskDates(updates, tz));
          return ok({ updated: result.updated, fields: result.fields, task_ids: ids }, [
            "Only the fields listed in data.fields were written; everything else is untouched.",
            "Verify with vikunja_list_tasks if you need to see the new state.",
          ]);
        },
      ),
  );

  // ----------------------------------------------------------- duplicate
  server.registerTool(
    "vikunja_duplicate_task",
    {
      title: "Duplicate task",
      description: `Duplicate a task within its project, copying its fields.
Useful as a template mechanism: duplicate, then rename with vikunja_update_task.`,
      inputSchema: z.object({ id: idSchema.describe("Id of the task to copy.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ id }) =>
      guard(
        "vikunja_duplicate_task",
        {
          401: ["The API token lacks the task-duplicate permission. Re-issue it in Vikunja (Settings, API tokens) with it enabled, or copy the task manually with vikunja_get_task and vikunja_create_task."],
          404: ["The task does not exist."],
        },
        async () => {
          const result = (await client.duplicateTask(id)) as VTask & { task?: VTask; duplicated_task?: VTask };
          const task = result.duplicated_task ?? result.task ?? result;
          const frontendUrl = await client.frontendUrl();
          return ok(taskView(task, ctx, frontendUrl), [`Copy created with id ${task.id}. Rename it with vikunja_update_task if needed.`]);
        },
      ),
  );
}
