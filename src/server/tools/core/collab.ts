import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import { RELATION_KINDS } from "../../vikunja/mappers.js";
import { fail, ok } from "../respond.js";
import { commentView, guard, idSchema } from "./helpers.js";

/** Comments, task relations and user lookup: the tools about how tasks relate to people and each other. */
export function registerCollabTools(server: McpServer, ctx: ToolContext): void {
  const { client, config } = ctx;

  server.registerTool(
    "vikunja_add_comment",
    {
      title: "Add comment",
      description: `Add a comment to a task. Comments are the right place for progress notes and context:
they keep the task description clean and preserve a chronological trail.
Markdown is supported. Read the thread back with vikunja_get_task.`,
      inputSchema: z.object({
        task_id: idSchema.describe("Task to comment on."),
        comment: z.string().min(1).max(20000).describe("Comment body (Markdown)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ task_id, comment }) =>
      guard(
        "vikunja_add_comment",
        { 404: ["The task id does not exist. Find it via vikunja_list_tasks."], 403: ["The token cannot comment on this task."] },
        async () => {
          const created = await client.createComment(task_id, comment);
          return ok({ task_id, ...commentView(created, config.timezone) }, [
            `Read the whole thread with vikunja_get_task (id=${task_id}).`,
          ]);
        },
      ),
  );

  server.registerTool(
    "vikunja_link_tasks",
    {
      title: "Link tasks",
      description: `Create or remove a relation between two tasks: build subtask trees, mark blockers or link duplicates.
The inverse relation is created automatically (linking A as "subtask" of B makes B a "parenttask" of A).
Relation kinds: ${RELATION_KINDS.join(", ")}.
Direction is FROM task_id TO other_task_id: relation_kind="subtask" means other_task_id is a subtask of task_id.`,
      inputSchema: z.object({
        task_id: idSchema.describe("The base task."),
        other_task_id: idSchema.describe("The task on the other end of the relation."),
        relation_kind: z
          .enum(RELATION_KINDS)
          .describe('Direction is FROM task_id TO other_task_id. "subtask" means other_task_id is a subtask of task_id.'),
        action: z.enum(["link", "unlink"]).optional().describe("link (default) creates the relation, unlink removes it."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ task_id, other_task_id, relation_kind, action = "link" }) =>
      guard(
        "vikunja_link_tasks",
        {
          409: ["The relation already exists. Inspect it with vikunja_get_task."],
          404: ["One of the task ids is wrong. Check both with vikunja_list_tasks."],
          400: ["Check that relation_kind is one of the allowed kinds and both tasks exist."],
        },
        async () => {
          if (task_id === other_task_id) {
            return fail("A task cannot be related to itself.", ["Pass two different task ids."]);
          }
          if (action === "unlink") {
            await client.deleteRelation(task_id, relation_kind, other_task_id);
            return ok({ task_id, other_task_id, relation_kind, action: "unlink" }, [
              "The inverse relation is removed automatically as well.",
              `Verify with vikunja_get_task (id=${task_id}).`,
            ]);
          }
          await client.createRelation(task_id, relation_kind, other_task_id);
          return ok({ task_id, other_task_id, relation_kind, action: "link" }, [
            `Task ${other_task_id} is now "${relation_kind}" of task ${task_id}. Vikunja creates the inverse relation automatically.`,
            `Inspect it with vikunja_get_task (id=${task_id}).`,
          ]);
        },
      ),
  );

  server.registerTool(
    "vikunja_find_users",
    {
      title: "Find users",
      description: `Find users who have access to a project, so you can assign tasks to them.
Returns numeric ids for assignee_ids in vikunja_create_task / vikunja_update_task.
Pass an empty search to list everyone with access.`,
      inputSchema: z.object({
        project_id: idSchema.describe("Project whose members to search."),
        search: z.string().max(100).optional().describe("Username fragment. Empty lists all members."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ project_id, search = "" }) =>
      guard(
        "vikunja_find_users",
        {
          401: ["The API token lacks the permission for user lookup. Assignees must then be passed as raw user ids."],
          404: ["The project does not exist. See vikunja_list_projects."],
        },
        async () => {
          const users = await client.searchProjectUsers(project_id, search);
          return ok(
            { count: users.length, users: users.map((u) => ({ id: u.id, username: u.username, name: u.name || null })) },
            users.length === 0
              ? ["Nobody matched. Users must have access to the project to be assignable; try an empty search."]
              : ["Pass the numeric id in assignee_ids of vikunja_create_task or vikunja_update_task."],
          );
        },
      ),
  );
}
