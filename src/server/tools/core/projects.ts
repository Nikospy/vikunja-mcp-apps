import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import type { VProject } from "../../vikunja/types.js";
import { fail, ok } from "../respond.js";
import { guard, hexColorSchema, idSchema, projectView } from "./helpers.js";

export function registerProjectTools(server: McpServer, ctx: ToolContext): void {
  const { client } = ctx;

  server.registerTool(
    "vikunja_list_projects",
    {
      title: "List projects",
      description: `List Vikunja projects with optional filtering.
Returns id, title, description, is_archived, is_favorite, parent_project_id, and identifier when one is set in Vikunja.
For a richer overview including labels and stats use vikunja_workspace_metadata instead.`,
      inputSchema: z.object({
        filters: z
          .object({
            is_archived: z
              .boolean()
              .optional()
              .describe("Include only archived (true) or only active (false). Omit to include both."),
            search: z.string().max(100).optional().describe("Case-insensitive substring match against title and description."),
            limit: z.number().int().min(1).max(100).optional().describe("Max projects to return. Default 50."),
          })
          .optional()
          .describe("Optional filters narrowing the result."),
      }),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ filters = {} }) =>
      guard("vikunja_list_projects", { default: ["Verify VIKUNJA_URL and the API token."] }, async () => {
        // The default listing hides archived projects; ask for them unless only active ones are wanted.
        let projects =
          filters.is_archived === false
            ? await client.getProjects()
            : await client
                .request<{ items?: VProject[] }>("GET", "/projects", {
                  query: { format: "markdown", is_archived: true, per_page: 1000 },
                })
                .then((r) => r.items ?? []);
        const total = projects.length;
        if (filters.is_archived !== undefined) projects = projects.filter((p) => !!p.is_archived === filters.is_archived);
        if (filters.search) {
          const q = filters.search.toLowerCase();
          projects = projects.filter(
            (p) => p.title.toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q),
          );
        }
        const matched = projects.length;
        projects = projects.slice(0, filters.limit ?? 50);
        return ok(
          { count: projects.length, matched, total_projects: total, projects: projects.map(projectView) },
          matched === 0
            ? ["No projects matched. Drop the filters or use vikunja_workspace_metadata to see everything."]
            : [
                "Use the id as filters.project_id in vikunja_list_tasks, or as project_id in vikunja_create_task.",
                ...(matched > projects.length ? [`Showing ${projects.length} of ${matched}; raise filters.limit or narrow filters.search.`] : []),
              ],
        );
      }),
  );

  server.registerTool(
    "vikunja_create_project",
    {
      title: "Create project",
      description: `Create a new Vikunja project.
Title is required. On success returns the new id, which you can pass to vikunja_create_task.
Pass parent_project_id to nest it under an existing project.`,
      inputSchema: z.object({
        title: z.string().min(1).max(250).describe("Project title. Required."),
        description: z.string().max(5000).optional().describe("Project description (Markdown allowed)."),
        color: hexColorSchema.optional().describe('Hex color, e.g. "#FF5733".'),
        parent_project_id: idSchema.optional().describe("Nest this project under another one."),
        is_archived: z.boolean().optional().describe("Create as archived. Defaults to false."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ is_archived, ...input }) =>
      guard(
        "vikunja_create_project",
        {
          400: ["Check that title is non-empty and color is a 6-digit hex value."],
          404: ["parent_project_id does not exist. Look it up with vikunja_list_projects."],
        },
        async () => {
          let project = await client.createProject(input);
          if (is_archived) project = await client.updateProject(project.id, { is_archived: true });
          return ok(projectView(project), [
            `Project id ${project.id} is ready. Call vikunja_create_task with project_id=${project.id} to add tasks.`,
          ]);
        },
      ),
  );

  server.registerTool(
    "vikunja_update_project",
    {
      title: "Update project",
      description: `Update an existing Vikunja project. Requires id plus at least one field to change.
Fields you omit stay unchanged (partial update).
To get the id use vikunja_workspace_metadata or vikunja_list_projects.`,
      inputSchema: z.object({
        id: idSchema.describe("Project id. Required."),
        title: z.string().min(1).max(250).optional().describe("New title."),
        description: z.string().max(5000).optional().describe("New description."),
        color: hexColorSchema.optional().describe("New hex color."),
        is_archived: z.boolean().optional().describe("Archive or un-archive."),
        is_favorite: z.boolean().optional().describe("Mark as favorite."),
        parent_project_id: idSchema.optional().describe("Move under a different parent project."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ id, ...updates }) =>
      guard(
        "vikunja_update_project",
        { 404: ["Confirm the project id exists via vikunja_list_projects."], 403: ["The token cannot write to this project."] },
        async () => {
          if (!Object.values(updates).some((v) => v !== undefined)) {
            return fail("Nothing to update: pass at least one field besides id.", [
              "Fields: title, description, color, is_archived, is_favorite, parent_project_id.",
            ]);
          }
          const project = await client.updateProject(id, updates);
          return ok(projectView(project), ["Call vikunja_list_projects to see the refreshed state."]);
        },
      ),
  );

  server.registerTool(
    "vikunja_delete_project",
    {
      title: "Delete project",
      description: `IRREVERSIBLE: permanently deletes a project and all its tasks.
Requires confirm=true as an explicit safeguard; ask the user before setting it.
Consider archiving (vikunja_update_project with is_archived=true) instead.`,
      inputSchema: z.object({
        id: idSchema.describe("Project id to delete."),
        confirm: z.boolean().describe("Must be true to actually delete."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ id, confirm }) =>
      guard(
        "vikunja_delete_project",
        {
          404: ["The project no longer exists (perhaps already deleted)."],
          403: ["Only users with admin rights on the project can delete it."],
        },
        async () => {
          if (confirm !== true) {
            return fail("Deletion not confirmed. This permanently deletes the project and every task in it.", [
              `If the user really wants this, call again with id=${id} and confirm=true.`,
              `To keep the data, archive instead: vikunja_update_project with id=${id} and is_archived=true.`,
            ]);
          }
          await client.deleteProject(id);
          return ok({ id, deleted: true }, [
            "Vikunja deleted the project's tasks along with it. Use vikunja_list_projects to confirm.",
          ]);
        },
      ),
  );
}
