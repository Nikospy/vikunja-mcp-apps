import { McpServer } from "@modelcontextprotocol/server";
import { registerApps } from "./apps/register.js";
import type { ToolContext } from "./context.js";
import { registerCoreTools } from "./tools/core/index.js";
import { registerSprintTools } from "./tools/sprints.js";
import { VERSION } from "./version.js";

const INSTRUCTIONS = `Vikunja task management with interactive views.
Start with vikunja_workspace_metadata when you need project, label or filter syntax details.
To SHOW work to the user prefer the view tools, which render interactive UIs: vikunja_show_dashboard (overview), vikunja_show_board (kanban), vikunja_show_timeline (Gantt, dependencies), vikunja_show_sprint (sprint planning with backlog), vikunja_show_tasks (grouped list). Their text result tells you what the user sees; do not repeat it in full.
Sprints are labels managed with vikunja_manage_sprint.`;

export function createServer(ctx: ToolContext, uiHtml?: string): McpServer {
  const server = new McpServer({ name: "vikunja-mcp-apps", version: VERSION }, { instructions: INSTRUCTIONS });
  registerCoreTools(server, ctx);
  registerSprintTools(server, ctx);
  registerApps(server, ctx, uiHtml);
  return server;
}
