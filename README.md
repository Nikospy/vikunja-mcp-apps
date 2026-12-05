# vikunja-mcp-apps

An MCP server for [Vikunja](https://vikunja.io) that does more than return JSON. When you ask
Claude or ChatGPT about your work, it can answer with an interactive view in the chat: a sprint
board you can drag cards on, a Gantt chart with dependencies, a sprint planner with burndown, and a
dashboard of what needs attention today.

Vikunja is the free, self-hosted store underneath. The views here are built for the chat, not
copied from Vikunja, so they also add things Vikunja lacks: sprints across projects, one board
over several projects, and dependency conflicts on the timeline.

![Dashboard](docs/screenshots/dashboard.png)

| Sprint planner (dark host) | Timeline |
| --- | --- |
| ![Sprint planner](docs/screenshots/sprint.png) | ![Timeline](docs/screenshots/timeline.png) |

## What you get

**Views** ([MCP Apps](https://modelcontextprotocol.io/extensions/apps)). They render inside any host that supports MCP Apps, including Claude (web and desktop), ChatGPT and VS Code:

| Tool | View |
| --- | --- |
| `vikunja_show_dashboard` | Today: overdue, due soon, in progress, the current sprint and per-project load |
| `vikunja_show_board` | Kanban for a project, a sprint or any filter. Columns from several projects are merged by name |
| `vikunja_show_timeline` | Gantt with drag-to-reschedule, resize, dependency arrows, late dependencies flagged, milestones, sprint bands |
| `vikunja_show_sprint` | Sprint planner: backlog beside the board, goal, progress, burndown |
| `vikunja_show_tasks` | Grouped list by project, label, priority, status, assignee, due date or sprint |

Changes made in a view (moving a card, ticking a task, dragging a bar) are written to Vikunja right
away and can be undone from the toast. Views take their colors and fonts from the host, in light and dark.

**Tools for the model.** 17 task tools with model-friendly inputs: projects, tasks (with
`YYYY-MM-DD` dates in your timezone, relations, labels, repeats), bulk updates, comments, labels,
user search, and `vikunja_manage_sprint` to plan, fill and close sprints. Every reply ends with
hints for the next step.

**Tools inside the open view.** While a view is open, the model can drive it: filter it, highlight
tasks, open a task's details, read what the user has selected, and refresh it. They are registered
with the MCP Apps SDK and mirrored to [WebMCP](https://webmachinelearning.github.io/webmcp/)
(`document.modelContext`) where the browser supports it.

## How sprints and plans map onto Vikunja

Vikunja has no sprints, so this server keeps them in plain Vikunja data you can still see and edit there:

- **A sprint is a label** whose description starts with
  `Sprint 2026-12-01 → 2026-12-14 · Goal: Ship onboarding`. Adding `State: closed` closes it.
  Labels are global, so a sprint can span projects.
- **A task is in a sprint** when it carries that label. The backlog holds the open tasks that are in
  no open sprint. Closing a sprint moves its unfinished tasks to the backlog, the next sprint or a sprint you name.
- **Waterfall plans** use start and end dates plus `precedes`/`blocking` relations. The timeline
  draws them as dependencies and flags a task that starts before the one it waits for ends.
- **Board columns** are each project's kanban buckets. A board over several projects merges
  buckets with the same name. Moving a card into a project's done bucket marks the task done, as in Vikunja.

## Requirements

- Vikunja 2.x (the server uses `/api/v2`) and an API token (Vikunja → Settings → API Tokens).
  Give the token the groups the tools use: projects, projects_views and projects_views_tasks
  (kanban columns), tasks with its sub-groups (assignees, comments, labels, relations), labels, and projects_users
  (user search). Without the project views groups the boards still work but show only To do / Done.
- Node.js 20 or newer, or Docker.

## Run it

### Locally over stdio (Claude Desktop, Claude Code, Cursor, VS Code)

```bash
git clone https://github.com/<you>/vikunja-mcp-apps.git
cd vikunja-mcp-apps
npm ci && npm run build
```

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "vikunja": {
      "command": "node",
      "args": ["/absolute/path/to/vikunja-mcp-apps/dist/server/cli.js"],
      "env": {
        "VIKUNJA_URL": "https://vikunja.example.com",
        "VIKUNJA_TOKEN": "tk_...",
        "TIMEZONE": "Europe/Berlin"
      }
    }
  }
}
```

### As a remote server (Claude web, ChatGPT, mobile)

```bash
cp .env.example .env        # fill in VIKUNJA_URL, VIKUNJA_TOKEN, MCP_AUTH_TOKEN, TIMEZONE
docker compose up -d --build
```

The container listens on `127.0.0.1:3000`. Put HTTPS in front of it (Caddy, nginx, Cloudflare Tunnel)
and connect your client to `https://your-host/mcp`.

Clients authenticate with `Authorization: Bearer <MCP_AUTH_TOKEN>`. Claude custom connectors accept
a static header like this. For a client that can only do OAuth or no authentication, set
`ALLOW_TOKEN_IN_PATH=true` and use `https://your-host/mcp/<MCP_AUTH_TOKEN>` as the URL. Treat that URL
as a secret, because proxies may log it.

Without Docker: `npm ci && npm run build && node dist/server/cli.js --http`.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `VIKUNJA_URL` | required | Base URL of your Vikunja. A trailing `/api/v1` or `/api/v2` is ignored |
| `VIKUNJA_TOKEN` | required | Vikunja API token |
| `TIMEZONE` | system zone | IANA zone for "today", sprint days and date-only input |
| `MCP_AUTH_TOKEN` | none | Bearer token for HTTP. Leave empty only on a trusted network |
| `ALLOW_TOKEN_IN_PATH` | `false` | Also accept `/mcp/<token>` |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | HTTP bind address (`0.0.0.0` in the Docker image) |
| `ALLOWED_HOSTS` | none | Host header allow-list, against DNS rebinding |
| `PUBLIC_URL` | none | Public URL of `/mcp`. Claude uses it to derive the views' sandbox domain |
| `UI_DOMAIN` | derived | Set the views' sandbox domain explicitly |
| `CORS_ORIGINS` | none | Origins allowed to call `/mcp` from a browser, for example MCP Inspector |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs go to stderr as JSON |

## Development

```bash
npm run dev          # server with reload (stdio by default; add -- --http for HTTP)
npm run dev:ui       # rebuild the view bundle on change
npm test             # unit tests; RUN_INTEGRATION=1 with VIKUNJA_URL/VIKUNJA_TOKEN adds live API tests
npm run test:e2e     # views in a real MCP Apps host (AppBridge + Playwright) against Vikunja
npm run seed:demo    # demo projects, sprints and a phased plan in a throwaway Vikunja
```

For a throwaway Vikunja: `docker run -p 3456:3456 -e VIKUNJA_SERVICE_PUBLICURL=http://localhost:3456/ vikunja/vikunja`.

The integration and end-to-end tests write to the Vikunja they point at. Use a test instance.

Layout: `src/server` (MCP server, Vikunja client, view builders), `src/shared/views.ts`
(the data contract between server and views), `src/ui` (React views, bundled into a single HTML
resource by Vite).

## License

MIT
