# vikunja-mcp-apps

An MCP server for [Vikunja](https://vikunja.io) that does more than return JSON. When you ask
Claude or ChatGPT about your work, it can answer with an interactive view in the chat: a sprint
board you can drag cards on, a Gantt chart with dependencies, a sprint planner with burndown, and a
dashboard of what needs attention today.

Vikunja is the free, self-hosted store underneath. The views here are built for the chat, not
copied from Vikunja, so they also add things Vikunja lacks: sprints across projects, one board
over several projects, and dependency conflicts on the timeline.

![Sprint board, a card dragged to another column](docs/screenshots/board-drag.gif)

![Dashboard](docs/screenshots/dashboard.png)

| Sprint planner (dark host) | Timeline |
| --- | --- |
| ![Sprint planner](docs/screenshots/sprint.png) | ![Timeline](docs/screenshots/timeline.png) |

## Why this one

- **The chat gets a UI, not a JSON dump.** Five views rendered as [MCP Apps](https://modelcontextprotocol.io/extensions/apps) in Claude, ChatGPT and VS Code; edits in a view are written straight to Vikunja, with Undo.
- **One remote server, your whole team.** OAuth 2.1 sign-in (PKCE, DCR, refresh rotation) against Vikunja accounts, 2FA included — or a single shared token if that is all you need.
- **Sprints without a plugin.** Planned on top of plain Vikunja labels and dates, so nothing is locked in.
- **Honest dates.** `2026-12-09` means your midnight, not UTC; deadlines count end dates; a repeating task survives timezone changes.
- **Tested like production.** 238 tests: unit, live integration, the OAuth flow with the official client, and the views end to end in a real MCP Apps host.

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

- Vikunja 2.x (the server uses `/api/v2`).
- With sign-in (OAuth) users need only their Vikunja account. Without it, an API token
  (Vikunja → Settings → API Tokens). Give the token the groups the tools use: projects, projects_views and projects_views_tasks
  (kanban columns), tasks with its sub-groups (assignees, comments, labels, relations), labels, and projects_users
  (user search). Without the project views groups the boards still work but show only To do / Done.
- Node.js 20 or newer, or Docker.

## Run it

### Locally over stdio (Claude Desktop, Claude Code, Cursor, VS Code)

```bash
git clone https://github.com/Nikospy/vikunja-mcp-apps.git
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

### As a remote server with sign-in (Claude web and desktop, ChatGPT, mobile)

Users add the server as a connector, click **Connect**, sign in to Vikunja on a page served by
this server, and land back in their assistant. Nobody edits config files or copies tokens.

<p align="center"><img src="docs/screenshots/sign-in.png" width="360" alt="Sign-in page"></p>

```bash
cp .env.example .env        # set PUBLIC_URL, and VIKUNJA_URL for one Vikunja
docker compose up -d --build
```

Put HTTPS in front of `127.0.0.1:3000` (Caddy, nginx, Cloudflare Tunnel). Then in Claude:
Settings → Connectors → Add custom connector → `https://your-host/mcp`. In ChatGPT: Settings →
Apps & Connectors → Create, same URL, authentication OAuth.

Two modes:

- **One Vikunja** (`VIKUNJA_URL` set): the page asks only for user name and password. Good for a
  team or a family on one instance.
- **Any Vikunja** (`VIKUNJA_URL` empty): the page also asks for the Vikunja address. For a public
  server that people with their own Vikunja can use. Addresses on private networks are refused
  unless `VIKUNJA_ALLOW_PRIVATE=true`.

What happens on sign-in:

- The password goes to Vikunja once, to create an API token named `vikunja-mcp-apps (AI assistant)`
  that is limited to projects, views, tasks, labels and filters and expires after a year. The
  password is not stored. Users can revoke the token in Vikunja → Settings → API Tokens, which
  also disconnects the assistant.
- Accounts with two-factor authentication get a second step for the code.
- Accounts that sign in through an external provider (OpenID) have no Vikunja password: they paste
  an API token instead ("Use an API token instead" on the page).
- The assistant gets its own access token (1 hour) and refresh token (30 days, rotated on each use).

Grants live in `DATA_DIR` (`/data` in the image, a volume in `docker-compose.yml`). Vikunja tokens
are encrypted with `OAUTH_SECRET`, or with a key generated into `DATA_DIR` on first start; OAuth
tokens are stored only as hashes. Back up the volume or set `OAUTH_SECRET`, otherwise users sign
in again after the data is lost.

The server implements what MCP clients expect: protected resource and authorization server
metadata, dynamic client registration, client ID metadata documents, PKCE (S256 only), resource
indicators and refresh token rotation.

### As a remote server with one shared token

For a single user and clients that send headers, skip OAuth: leave `PUBLIC_URL` empty (or set
`OAUTH=off`) and set `VIKUNJA_URL`, `VIKUNJA_TOKEN` and `MCP_AUTH_TOKEN`. Clients send
`Authorization: Bearer <MCP_AUTH_TOKEN>`; Claude custom connectors accept a static header like this.
For a client that can only do OAuth or no authentication, set `ALLOW_TOKEN_IN_PATH=true` and use
`https://your-host/mcp/<MCP_AUTH_TOKEN>` as the URL. Treat that URL as a secret, because proxies may
log it.

Both can run at once: with OAuth on, a request carrying `MCP_AUTH_TOKEN` uses the shared account.

Without Docker: `npm ci && npm run build && node dist/server/cli.js --http`.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `VIKUNJA_URL` | none | Base URL of your Vikunja. A trailing `/api/v1` or `/api/v2` is ignored. Required for stdio and the shared token; with OAuth it fixes the instance |
| `VIKUNJA_TOKEN` | none | Vikunja API token of the shared account (stdio, or HTTP with `MCP_AUTH_TOKEN`) |
| `TIMEZONE` | system zone | IANA zone for "today", sprint days and date-only input. With OAuth, a user's own Vikunja timezone wins |
| `PUBLIC_URL` | none | Public URL of `/mcp`, e.g. `https://mcp.example.com/mcp`. Turns on OAuth sign-in; Claude also derives the views' sandbox domain from it |
| `OAUTH` | on with `PUBLIC_URL` | `off` keeps the shared token only |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where OAuth clients, grants and the generated key are stored |
| `OAUTH_SECRET` | generated key file | Secret for encrypting stored Vikunja tokens |
| `VIKUNJA_ALLOW_PRIVATE` | `false` | Any-Vikunja mode: allow addresses on private networks |
| `MCP_AUTH_TOKEN` | none | Bearer token for the shared account over HTTP |
| `ALLOW_TOKEN_IN_PATH` | `false` | Also accept `/mcp/<token>` |
| `HOST`, `PORT` | `127.0.0.1`, `3000` | HTTP bind address (`0.0.0.0` in the Docker image) |
| `ALLOWED_HOSTS` | none | Host header allow-list, against DNS rebinding |
| `TRUST_PROXY` | private ranges | Express `trust proxy` setting, for client IPs in sign-in rate limits |
| `UI_DOMAIN` | derived | Set the views' sandbox domain explicitly |
| `CORS_ORIGINS` | none | Origins allowed to call `/mcp` from a browser, for example MCP Inspector |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs go to stderr as JSON |

## Development

```bash
npm run dev          # server with reload (stdio by default; add -- --http for HTTP)
npm run dev:ui       # rebuild the view bundle on change
npm test             # unit tests; RUN_INTEGRATION=1 with VIKUNJA_URL/VIKUNJA_TOKEN adds live API tests
npm run test:e2e     # views in a real MCP Apps host (AppBridge + Playwright) against Vikunja
npm run test:oauth   # OAuth flow with the official MCP client; VIKUNJA_URL, VIKUNJA_USER, VIKUNJA_PASSWORD
npm run seed:demo    # demo projects, sprints and a phased plan in a throwaway Vikunja
```

For a throwaway Vikunja: `docker run -p 3456:3456 -e VIKUNJA_SERVICE_PUBLICURL=http://localhost:3456/ vikunja/vikunja`.

The integration and end-to-end tests write to the Vikunja they point at. Use a test instance.

Layout: `src/server` (MCP server, Vikunja client, view builders), `src/shared/views.ts`
(the data contract between server and views), `src/ui` (React views, bundled into a single HTML
resource by Vite).

## License

MIT

<a href="https://glama.ai/mcp/servers/Nikospy/vikunja-mcp-apps">
  <img src="https://glama.ai/mcp/servers/Nikospy/vikunja-mcp-apps/badges/score.svg" alt="vikunja-mcp-apps MCP server score badge" height="20">
</a>
