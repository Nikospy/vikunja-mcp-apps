/**
 * The core model-facing tools: projects, tasks, comments, relations, labels, users and
 * workspace discovery. Interactive-view tools live elsewhere (src/server/apps).
 */
import type { McpServer } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import { registerCollabTools } from "./collab.js";
import { registerLabelTools } from "./labels.js";
import { registerProjectTools } from "./projects.js";
import { registerTaskTools } from "./tasks.js";
import { registerWorkspaceTools } from "./workspace.js";

export function registerCoreTools(server: McpServer, ctx: ToolContext): void {
  registerWorkspaceTools(server, ctx);
  registerProjectTools(server, ctx);
  registerTaskTools(server, ctx);
  registerCollabTools(server, ctx);
  registerLabelTools(server, ctx);
}

export const CORE_TOOL_NAMES = [
  "vikunja_workspace_metadata",
  "vikunja_list_projects",
  "vikunja_create_project",
  "vikunja_update_project",
  "vikunja_delete_project",
  "vikunja_list_tasks",
  "vikunja_get_task",
  "vikunja_create_task",
  "vikunja_update_task",
  "vikunja_delete_task",
  "vikunja_bulk_update_tasks",
  "vikunja_duplicate_task",
  "vikunja_add_comment",
  "vikunja_link_tasks",
  "vikunja_manage_label",
  "vikunja_find_users",
] as const;
