/**
 * Builds the view payloads (structuredContent) and the matching text summaries for the model.
 * The model never sees structuredContent, so every builder also returns `summary`.
 */
import type {
  BoardColumn,
  BoardView,
  DashboardView,
  Dependency,
  GroupBy,
  ListView,
  SprintInfo,
  SprintView,
  TaskCard,
  TaskGroup,
  TimelineView,
} from "../../shared/views.js";
import { PRIORITY_LABELS } from "../../shared/views.js";
import type { ToolContext } from "../context.js";
import { cardLine, deadline, toCard } from "../domain/cards.js";
import { addDays, dayIn, startOfWeek } from "../domain/dates.js";
import { currentSprint, nextSprintName, resolveSprint, sprintStats } from "../domain/sprints.js";
import { VikunjaError } from "../vikunja/client.js";
import type { VProjectView, VTask } from "../vikunja/types.js";
import { type Base, loadBase, projectNames, projectTree, realProjects, resolveProject } from "./data.js";

export interface Built<T> {
  view: T;
  summary: string;
}

export class ViewInputError extends Error {
  constructor(message: string, public next: string[]) {
    super(message);
  }
}

function meta(ctx: ToolContext, base: Base, tool: string, args: Record<string, unknown>) {
  return {
    vikunjaUrl: base.vikunjaUrl,
    timezone: ctx.config.timezone,
    generatedAt: new Date().toISOString(),
    source: { tool, args },
  };
}

const localDay = (iso: string | null, tz: string) => (iso ? dayIn(tz, new Date(iso)) : null);

function byUrgency(a: TaskCard, b: TaskCard): number {
  const ad = deadline(a) ?? "9999";
  const bd = deadline(b) ?? "9999";
  if (ad !== bd) return ad.localeCompare(bd);
  return b.priority - a.priority || a.id - b.id;
}

function list(cards: TaskCard[], max = 12): string {
  if (cards.length === 0) return "  (none)";
  const lines = cards.slice(0, max).map((c) => `  - ${cardLine(c)}`);
  if (cards.length > max) lines.push(`  - … and ${cards.length - max} more`);
  return lines.join("\n");
}

function requireProject(base: Base, ref: number | string) {
  const project = resolveProject(base.projects, ref);
  if (!project) {
    throw new ViewInputError(`No project matches "${ref}".`, [`Known projects: ${projectNames(base.projects)}`]);
  }
  return project;
}

function requireSprint(ctx: ToolContext, base: Base, ref: number | string | undefined): SprintInfo {
  const sprint = resolveSprint(base.sprints, ref, ctx.config.timezone);
  if (!sprint) {
    const known = base.sprints.map((s) => `${s.name} (${s.id}, ${s.state})`).join(", ");
    throw new ViewInputError(
      base.sprints.length ? `No sprint matches "${ref ?? "current"}".` : "There are no sprints yet.",
      base.sprints.length
        ? [`Known sprints: ${known}`]
        : ["Create one with vikunja_manage_sprint action=create (default length 2 weeks from today)."],
    );
  }
  return sprint;
}

// ---------------------------------------------------------------- dashboard

export async function buildDashboard(ctx: ToolContext): Promise<Built<DashboardView>> {
  const tz = ctx.config.timezone;
  const base = await loadBase(ctx);
  const [open, doneWeek] = await Promise.all([
    ctx.client.getAllTasks({ filter: "done = false", filter_timezone: tz }),
    ctx.client.getAllTasks({ filter: "done = true && done_at >= now-7d", filter_timezone: tz }),
  ]);
  const cards = open.map((t) => toCard(t, base.cardCtx));
  const doneCards = doneWeek.map((t) => toCard(t, base.cardCtx));
  const today = dayIn(tz);
  const weekEnd = addDays(today, 7);

  // Deadline = due date, else end date (see deadline()).
  const overdue = cards.filter((c) => (localDay(deadline(c), tz) ?? "9999") < today).sort(byUrgency);
  const dueToday = cards.filter((c) => localDay(deadline(c), tz) === today).sort(byUrgency);
  const upcoming = cards
    .filter((c) => {
      const d = localDay(deadline(c), tz);
      return d !== null && d > today && d <= weekEnd;
    })
    .sort(byUrgency);
  const inProgress = cards.filter((c) => c.percent > 0).sort((a, b) => b.percent - a.percent);

  const projects = realProjects(base.projects)
    .map((p) => ({
      id: p.id,
      title: p.title,
      color: base.cardCtx.projects.get(p.id) ? toColor(p.hex_color) : null,
      open: cards.filter((c) => c.projectId === p.id).length,
      overdue: overdue.filter((c) => c.projectId === p.id).length,
      doneWeek: doneCards.filter((c) => c.projectId === p.id).length,
    }))
    .filter((p) => p.open > 0 || p.doneWeek > 0)
    .sort((a, b) => b.overdue - a.overdue || b.open - a.open);

  let sprint: DashboardView["sprint"] = null;
  const current = currentSprint(base.sprints, tz);
  if (current) {
    const sprintTasks = await ctx.client.getAllTasks({ filter: `labels in ${current.id}`, filter_timezone: tz });
    sprint = { ...current, stats: sprintStats(current, sprintTasks.map((t) => toCard(t, base.cardCtx)), tz) };
  }

  const view: DashboardView = {
    view: "dashboard",
    ...meta(ctx, base, "vikunja_show_dashboard", {}),
    counts: {
      overdue: overdue.length,
      today: dueToday.length,
      week: upcoming.length,
      inProgress: inProgress.length,
      doneWeek: doneCards.length,
      open: cards.length,
    },
    overdue: overdue.slice(0, 50),
    today: dueToday.slice(0, 50),
    upcoming: upcoming.slice(0, 50),
    inProgress: inProgress.slice(0, 20),
    projects,
    sprint,
  };

  const summary = [
    `Dashboard for ${today} (${tz}). Open: ${cards.length}, overdue: ${overdue.length}, due today: ${dueToday.length}, due or ending in the next 7 days: ${upcoming.length}, in progress: ${inProgress.length}, done in the last 7 days: ${doneCards.length}.`,
    sprint
      ? `Current sprint: ${sprint.name} (id ${sprint.id}, ${sprint.start} → ${sprint.end}), ${sprint.stats.done}/${sprint.stats.total} done, ${sprint.stats.daysLeft} days left.${sprint.goal ? ` Goal: ${sprint.goal}` : ""}`
      : "No active sprint.",
    `Overdue:\n${list(overdue)}`,
    `Due today:\n${list(dueToday)}`,
    `Next 7 days:\n${list(upcoming, 8)}`,
    "The user sees this as an interactive dashboard; do not repeat the lists back in full.",
  ].join("\n\n");
  return { view, summary };
}

function toColor(hex?: string | null): string | null {
  return hex && /^#?[0-9a-f]{6}$/i.test(hex) ? `#${hex.replace(/^#/, "").toLowerCase()}` : null;
}

// ---------------------------------------------------------------- boards

const normalizeTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
const DONE_KEY = "done";

/**
 * Columns for tasks spread over one or more projects. Each project keeps its own kanban
 * buckets; buckets with the same title (ignoring case and punctuation: "To-Do" = "todo")
 * become one column, and every project's done bucket joins one Done column.
 * Projects without a kanban view fall back to To do / Done by the done flag.
 */
/** 401/403 on views and buckets: the API token was created without those permissions. */
const isDenied = (err: unknown) => err instanceof VikunjaError && (err.status === 401 || err.status === 403);
const DENIED_NOTE =
  "The Vikunja API token cannot read kanban views, so tasks are shown as To do / Done. For the real columns, create a token that also has the project views and buckets permissions.";

/** The project's kanban view, or undefined when it has none or the token may not read views. */
async function kanbanView(ctx: ToolContext, projectId: number): Promise<{ view?: VProjectView; denied: boolean }> {
  try {
    return { view: await ctx.client.getKanbanView(projectId), denied: false };
  } catch (err) {
    if (isDenied(err)) return { denied: true };
    throw err;
  }
}

export async function mergedColumns(
  ctx: ToolContext,
  base: Base,
  projectIds: number[],
  filter: string | undefined,
  doneLimit = 30,
): Promise<{ columns: BoardColumn[]; notes: string[] }> {
  type Acc = BoardColumn & { rank: number[] };
  const columns = new Map<string, Acc>();
  const notes: string[] = [];
  const fallback: TaskCard[] = [];

  const results = await Promise.all(
    projectIds.map(async (pid) => {
      const { view, denied } = await kanbanView(ctx, pid);
      if (!view) return { pid, view: undefined, buckets: [], denied };
      try {
        const buckets = await ctx.client.getBucketsWithTasks(pid, view.id, filter ? { filter, filter_timezone: ctx.config.timezone } : {});
        return { pid, view, buckets, denied: false };
      } catch (err) {
        if (isDenied(err)) return { pid, view: undefined, buckets: [], denied: true };
        throw err;
      }
    }),
  );

  let deniedAny = false;
  for (const { pid, view, buckets, denied } of results) {
    if (!view) {
      if (denied) deniedAny = true;
      else notes.push(`${base.projectMap.get(pid)?.title ?? pid} has no kanban view; its tasks are placed by done/not done.`);
      const tasks = await ctx.client.getAllTasks({ project_id: pid, ...(filter ? { filter } : {}), filter_timezone: ctx.config.timezone });
      fallback.push(...tasks.map((t) => toCard(t, base.cardCtx)));
      continue;
    }
    const sorted = [...buckets].sort((a, b) => a.position - b.position);
    sorted.forEach((bucket, index) => {
      const isDone = bucket.id === view.done_bucket_id;
      const key = isDone ? DONE_KEY : normalizeTitle(bucket.title) || `bucket-${bucket.id}`;
      let col = columns.get(key);
      if (!col) {
        col = { key, title: bucket.title, limit: 0, isDone, buckets: [], tasks: [], rank: [] };
        columns.set(key, col);
      }
      col.buckets.push({ projectId: pid, viewId: view.id, bucketId: bucket.id });
      col.rank.push(isDone ? 1e6 : index / Math.max(1, sorted.length - 1));
      if (projectIds.length === 1) col.limit = bucket.limit;
      col.tasks.push(...(bucket.tasks ?? []).map((t: VTask) => ({ ...toCard(t, base.cardCtx), bucketId: bucket.id })));
    });
  }

  if (deniedAny) notes.push(DENIED_NOTE);
  // Vikunja does not always apply "done = false" to the done bucket; enforce it here.
  if (filter && /\bdone = false\b/.test(filter) && !/\|\|/.test(filter)) for (const col of columns.values()) col.tasks = col.tasks.filter((t) => !t.done);
  if (fallback.length) {
    const todo = columns.get("todo") ?? { key: "todo", title: "To do", limit: 0, isDone: false, buckets: [], tasks: [], rank: [0] };
    const done = columns.get(DONE_KEY) ?? { key: DONE_KEY, title: "Done", limit: 0, isDone: true, buckets: [], tasks: [], rank: [1e6] };
    todo.tasks.push(...fallback.filter((c) => !c.done));
    done.tasks.push(...fallback.filter((c) => c.done));
    columns.set(todo.key, todo);
    columns.set(done.key, done);
  }

  const out = [...columns.values()]
    .sort((a, b) => avg(a.rank) - avg(b.rank))
    .map(({ rank: _rank, ...col }) => {
      if (col.isDone && col.tasks.length > doneLimit) {
        notes.push(`Done shows the ${doneLimit} most recently finished of ${col.tasks.length} tasks.`);
        col.tasks = [...col.tasks].sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? "")).slice(0, doneLimit);
      }
      return col;
    });
  return { columns: out, notes };
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function boardSummary(title: string, columns: BoardColumn[], notes: string[] = []): string {
  const lines = columns.map((c) => `${c.title} (${c.tasks.length}):\n${list(c.isDone ? [] : c.tasks, 10)}`);
  const noteText = notes.length ? `\n\nNotes: ${notes.join(" ")}` : "";
  return `${title}\n\n${lines.join("\n\n")}${noteText}\n\nThe user sees this as an interactive kanban board and can drag cards between columns.`;
}

export async function buildBoard(
  ctx: ToolContext,
  args: { project?: number | string; sprint?: number | string; filter?: string; include_done?: boolean },
): Promise<Built<BoardView>> {
  const base = await loadBase(ctx);
  const tz = ctx.config.timezone;
  const hasSprint = args.sprint !== undefined && args.sprint !== "";
  // include_done: undefined = Done column with the most recently finished tasks; false = open tasks
  // only; true = every done task.
  const doneLimit = args.include_done ? 500 : 30;
  const withDone = (filter: string | undefined) => (args.include_done === false ? and(filter, "done = false") : filter);
  const doneSource = { ...(args.include_done !== undefined ? { include_done: args.include_done } : {}) };

  if (args.project !== undefined && args.project !== "") {
    const project = requireProject(base, args.project);
    const asked = hasSprint ? requireSprint(ctx, base, args.sprint) : null;
    const filter = withDone(and(args.filter, asked ? `labels in ${asked.id}` : undefined));
    // Without a readable kanban view the board falls back to To do / Done (see mergedColumns).
    const { view } = await kanbanView(ctx, project.id);
    const { columns, notes } = await mergedColumns(ctx, base, [project.id], filter, doneLimit);
    // The sprint this project's cards belong to: the one asked for, else the current sprint when the
    // board has its cards, else the active sprint with the most open cards here.
    const sprint = asked ?? sprintOfCards(base, columns.flatMap((c) => c.tasks), tz);
    const title = asked ? `${project.title} · ${asked.name}` : project.title;
    return {
      view: {
        view: "board",
        ...meta(ctx, base, "vikunja_show_board", { project: project.id, ...(asked ? { sprint: asked.id } : {}), ...(args.filter ? { filter: args.filter } : {}), ...doneSource }),
        title,
        scope: { kind: "project", projectId: project.id, viewId: view?.id ?? 0 },
        columns,
        sprint,
        notes,
      },
      summary: boardSummary(
        `Board of project "${project.title}" (id ${project.id})${asked ? `, only ${asked.name}` : ""}.${sprint ? ` Sprint: ${sprint.name} (id ${sprint.id}, ${sprint.start} → ${sprint.end}).` : ""}`,
        columns,
        notes,
      ),
    };
  }

  // No arguments: the current sprint if there is one, otherwise all open work.
  const noScope = !hasSprint && !args.filter;
  if (noScope && !currentSprint(base.sprints, tz)) {
    const filter = args.include_done ? "done = false || done_at >= now-14d" : "done = false";
    const tasks = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
    const projectIds = [...new Set(tasks.map((t) => t.project_id))];
    const { columns, notes } = await mergedColumns(ctx, base, projectIds, filter, doneLimit);
    return {
      view: {
        view: "board",
        ...meta(ctx, base, "vikunja_show_board", doneSource),
        title: "All open work",
        scope: { kind: "filter", filter },
        columns,
        sprint: null,
        notes,
      },
      summary: boardSummary(`Board of all open work across ${projectIds.length} project(s); there is no current sprint.`, columns, notes),
    };
  }

  if (hasSprint || !args.filter) {
    const sprint = requireSprint(ctx, base, args.sprint);
    const filter = withDone(and(args.filter, `labels in ${sprint.id}`))!;
    const tasks = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
    const projectIds = [...new Set(tasks.map((t) => t.project_id))];
    const { columns, notes } = await mergedColumns(ctx, base, projectIds, filter, doneLimit);
    return {
      view: {
        view: "board",
        ...meta(ctx, base, "vikunja_show_board", { sprint: sprint.id, ...(args.filter ? { filter: args.filter } : {}), ...doneSource }),
        title: sprint.name,
        scope: { kind: "sprint", sprintId: sprint.id },
        columns,
        sprint,
        notes,
      },
      summary: boardSummary(`Board of ${sprint.name} (sprint id ${sprint.id}, ${sprint.start} → ${sprint.end}).`, columns, notes),
    };
  }

  const filter = withDone(args.filter)!;
  const tasks = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
  const projectIds = [...new Set(tasks.map((t) => t.project_id))];
  const { columns, notes } = await mergedColumns(ctx, base, projectIds, filter, doneLimit);
  return {
    view: {
      view: "board",
      ...meta(ctx, base, "vikunja_show_board", { filter: args.filter!, ...doneSource }),
      title: `Filter: ${args.filter}`,
      scope: { kind: "filter", filter },
      columns,
      sprint: null,
      notes,
    },
    summary: boardSummary(`Board for filter "${filter}".`, columns, notes),
  };
}

/** Joins filter parts with && (each part in parentheses). */
function and(...parts: (string | undefined)[]): string | undefined {
  const xs = parts.filter((p): p is string => Boolean(p && p.trim()));
  if (!xs.length) return undefined;
  return xs.length === 1 ? xs[0] : xs.map((p) => `(${p})`).join(" && ");
}

/** The sprint a set of cards is worked in: the current sprint if any card is in it, else the open sprint with most cards. */
function sprintOfCards(base: Base, cards: TaskCard[], tz: string): SprintInfo | null {
  const ids = new Map<number, number>();
  for (const c of cards) if (c.sprintId) ids.set(c.sprintId, (ids.get(c.sprintId) ?? 0) + (c.done ? 0.01 : 1));
  if (!ids.size) return null;
  const current = currentSprint(base.sprints, tz);
  if (current && ids.has(current.id)) return current;
  const open = base.sprints.filter((s) => s.state !== "closed" && ids.has(s.id)).sort((a, b) => ids.get(b.id)! - ids.get(a.id)!);
  return open[0] ?? null;
}

// ---------------------------------------------------------------- timeline

export async function buildTimeline(
  ctx: ToolContext,
  args: { project?: number | string; sprint?: number | string; filter?: string; from?: string; to?: string; include_done?: boolean },
): Promise<Built<TimelineView>> {
  const base = await loadBase(ctx);
  const tz = ctx.config.timezone;
  let filter: string;
  let title: string;
  const sourceArgs: Record<string, unknown> = {};

  if (args.project !== undefined && args.project !== "") {
    const project = requireProject(base, args.project);
    const ids = [...projectTree(base.projects, project.id)];
    filter = `project in ${ids.join(", ")}`;
    title = project.title;
    sourceArgs.project = project.id;
  } else if (args.sprint !== undefined && args.sprint !== "") {
    const sprint = requireSprint(ctx, base, args.sprint);
    filter = `labels in ${sprint.id}`;
    title = sprint.name;
    sourceArgs.sprint = sprint.id;
  } else {
    filter = args.filter || "done = false";
    title = args.filter ? `Filter: ${args.filter}` : "All open work";
    if (args.filter) sourceArgs.filter = args.filter;
  }
  if (!args.include_done && !/done\s*=/.test(filter)) filter = `(${filter}) && (done = false || done_at >= now-14d)`;
  if (args.include_done) sourceArgs.include_done = true;

  const raw = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
  const cards = raw.map((t) => toCard(t, base.cardCtx));
  const scheduled = cards.filter((c) => c.start || c.end || c.due);
  const unscheduled = cards.filter((c) => !c.start && !c.end && !c.due && !c.done).sort(byUrgency);

  const ids = new Set(scheduled.map((c) => c.id));
  const deps: Dependency[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    const rel = t.related_tasks ?? {};
    for (const [kind, list] of [["precedes", rel.precedes], ["blocking", rel.blocking]] as const) {
      for (const other of list ?? []) {
        const key = `${t.id}>${other.id}`;
        if (ids.has(t.id) && ids.has(other.id) && !seen.has(key)) {
          seen.add(key);
          deps.push({ from: t.id, to: other.id, kind });
        }
      }
    }
  }

  const days = scheduled.flatMap((c) => [c.start, c.end, c.due].filter(Boolean).map((d) => dayIn(tz, new Date(d!))));
  const today = dayIn(tz);
  let start = args.from || (days.length ? days.reduce((a, b) => (a < b ? a : b)) : addDays(today, -7));
  let end = args.to || (days.length ? days.reduce((a, b) => (a > b ? a : b)) : addDays(today, 28));
  if (!args.from) start = startOfWeek(addDays(start, -2));
  if (!args.to) end = addDays(end, 4);
  if (end <= start) end = addDays(start, 14);

  if (args.from) sourceArgs.from = args.from;
  if (args.to) sourceArgs.to = args.to;
  const view: TimelineView = {
    view: "timeline",
    ...meta(ctx, base, "vikunja_show_timeline", sourceArgs),
    title,
    range: { start, end },
    tasks: scheduled.sort((a, b) => (a.start ?? a.due ?? "").localeCompare(b.start ?? b.due ?? "")),
    unscheduled: unscheduled.slice(0, 100),
    dependencies: deps,
    sprints: base.sprints.filter((s) => s.end >= start && s.start <= end),
  };

  const late = deps.filter((d) => {
    const a = scheduled.find((c) => c.id === d.from);
    const b = scheduled.find((c) => c.id === d.to);
    const aEnd = a?.end ?? a?.due;
    const bStart = b?.start ?? b?.due;
    return aEnd && bStart && bStart < aEnd;
  });
  const summary = [
    `Timeline "${title}", ${start} → ${end}: ${scheduled.length} scheduled tasks, ${unscheduled.length} open tasks without dates, ${deps.length} dependencies.`,
    late.length ? `Dependency conflicts (successor starts before its predecessor ends): ${late.map((d) => `#${d.from} → #${d.to}`).join(", ")}.` : "No dependency conflicts.",
    `Scheduled:\n${list(view.tasks, 15)}`,
    unscheduled.length ? `Without dates (shown beside the chart so they can be scheduled):\n${list(unscheduled, 8)}` : "",
    "The user sees this as an interactive Gantt chart and can drag bars to reschedule.",
  ]
    .filter(Boolean)
    .join("\n\n");
  return { view, summary };
}

// ---------------------------------------------------------------- sprint planning

export async function buildSprint(ctx: ToolContext, args: { sprint?: number | string; project?: number | string }): Promise<Built<SprintView>> {
  const base = await loadBase(ctx);
  const tz = ctx.config.timezone;
  const today = dayIn(tz);
  const last = [...base.sprints].sort((a, b) => b.end.localeCompare(a.end))[0];
  const nextStart = last && last.end >= today ? addDays(last.end, 1) : today;
  const suggestedNext = { name: nextSprintName(base.sprints), start: nextStart, end: addDays(nextStart, 13) };

  const open = await ctx.client.getAllTasks({ filter: "done = false", filter_timezone: tz });
  const sprintIds = new Set(base.sprints.filter((s) => s.state !== "closed").map((s) => s.id));
  // project: limit the backlog to one project and its sub-projects (the sprint itself stays whole).
  const backlogProjects = args.project !== undefined && args.project !== "" ? projectTree(base.projects, requireProject(base, args.project).id) : null;
  const backlogAll = open
    .filter((t) => !(t.labels ?? []).some((l) => sprintIds.has(l.id)))
    .filter((t) => !backlogProjects || backlogProjects.has(t.project_id))
    .map((t) => toCard(t, base.cardCtx))
    .sort((a, b) => b.priority - a.priority || byUrgency(a, b));

  const sprint = args.sprint === undefined || args.sprint === "" ? currentSprint(base.sprints, tz) : requireSprint(ctx, base, args.sprint);

  if (!sprint) {
    return {
      view: {
        view: "sprint",
        ...meta(ctx, base, "vikunja_show_sprint", args.project !== undefined && args.project !== "" ? { project: args.project } : {}),
        sprint: null,
        stats: null,
        columns: [],
        backlog: backlogAll.slice(0, 150),
        backlogTotal: backlogAll.length,
        otherSprints: base.sprints,
        suggestedNext,
        notes: [],
      },
      summary: `There is no current sprint. Backlog: ${backlogAll.length} open tasks. The user sees a sprint planner with an option to start "${suggestedNext.name}" (${suggestedNext.start} → ${suggestedNext.end}). To create it yourself call vikunja_manage_sprint action=create.`,
    };
  }

  const filter = `labels in ${sprint.id}`;
  const tasks = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
  const cards = tasks.map((t) => toCard(t, base.cardCtx));
  const stats = sprintStats(sprint, cards, tz);
  const projectIds = [...new Set(tasks.map((t) => t.project_id))];
  const { columns, notes } = await mergedColumns(ctx, base, projectIds, filter, 200);

  const view: SprintView = {
    view: "sprint",
    ...meta(ctx, base, "vikunja_show_sprint", { sprint: sprint.id, ...(args.project !== undefined && args.project !== "" ? { project: args.project } : {}) }),
    sprint,
    stats,
    columns,
    backlog: backlogAll.slice(0, 150),
    backlogTotal: backlogAll.length,
    otherSprints: base.sprints.filter((s) => s.id !== sprint.id),
    suggestedNext,
    notes,
  };
  const openInSprint = cards.filter((c) => !c.done);
  const summary = [
    `${sprint.name} (sprint id ${sprint.id}, ${sprint.state}, ${sprint.start} → ${sprint.end}, ${stats.daysLeft} days left). ${stats.done}/${stats.total} done.${sprint.goal ? ` Goal: ${sprint.goal}` : ""}`,
    `Open in sprint:\n${list(openInSprint, 15)}`,
    `Backlog: ${backlogAll.length} open tasks outside any sprint. Top by priority:\n${list(backlogAll, 8)}`,
    "The user sees a sprint planner: board of the sprint plus the backlog; they can drag tasks between them.",
  ].join("\n\n");
  return { view, summary };
}

// ---------------------------------------------------------------- grouped list

const MAX_LIST = 500;

export async function buildList(
  ctx: ToolContext,
  args: { project?: number | string; sprint?: number | string; filter?: string; search?: string; group_by?: GroupBy; include_done?: boolean },
): Promise<Built<ListView>> {
  const base = await loadBase(ctx);
  const tz = ctx.config.timezone;
  const groupBy: GroupBy = args.group_by ?? (args.project ? "status" : "project");
  const parts: string[] = [];
  const sourceArgs: Record<string, unknown> = { group_by: groupBy };
  let title = "Tasks";

  if (args.project !== undefined && args.project !== "") {
    const project = requireProject(base, args.project);
    parts.push(`project in ${[...projectTree(base.projects, project.id)].join(", ")}`);
    title = project.title;
    sourceArgs.project = project.id;
  }
  if (args.sprint !== undefined && args.sprint !== "") {
    const sprint = requireSprint(ctx, base, args.sprint);
    parts.push(`labels in ${sprint.id}`);
    title = title === "Tasks" ? sprint.name : `${title} · ${sprint.name}`;
    sourceArgs.sprint = sprint.id;
  }
  if (args.filter) {
    parts.push(`(${args.filter})`);
    sourceArgs.filter = args.filter;
    if (title === "Tasks") title = `Filter: ${args.filter}`;
  }
  if (!args.include_done && !/done\s*=/.test(args.filter ?? "")) parts.push("done = false");
  if (args.include_done) sourceArgs.include_done = true;
  if (args.search) sourceArgs.search = args.search;

  const filter = parts.join(" && ") || undefined;
  let raw: VTask[];
  if (args.search) {
    const page = await ctx.client.getTasks({ filter, search: args.search, per_page: MAX_LIST, filter_timezone: tz });
    raw = page.items;
    if (title === "Tasks") title = `Search: ${args.search}`;
  } else {
    raw = await ctx.client.getAllTasks({ filter, filter_timezone: tz });
  }
  const total = raw.length;
  const cards = raw.slice(0, MAX_LIST).map((t) => toCard(t, base.cardCtx));
  const groups = groupCards(cards, groupBy, base, tz);

  const view: ListView = {
    view: "list",
    ...meta(ctx, base, "vikunja_show_tasks", sourceArgs),
    title,
    groupBy,
    groups,
    total,
    truncated: total > MAX_LIST,
  };
  const summary = [
    `${title}: ${total} tasks grouped by ${groupBy}.`,
    ...groups.map((g) => `${g.title} (${g.tasks.length}):\n${list(g.tasks, 6)}`),
    "The user sees this as an interactive grouped list.",
  ].join("\n\n");
  return { view, summary };
}

function groupCards(cards: TaskCard[], groupBy: GroupBy, base: Base, tz: string): TaskGroup[] {
  const groups = new Map<string, TaskGroup & { order: number | string }>();
  const add = (key: string, title: string, color: string | null, order: number | string, card: TaskCard) => {
    let g = groups.get(key);
    if (!g) {
      g = { key, title, color, tasks: [], order };
      groups.set(key, g);
    }
    g.tasks.push(card);
  };
  const today = dayIn(tz);
  for (const c of cards) {
    switch (groupBy) {
      case "project":
        add(`p${c.projectId}`, c.projectTitle, c.projectColor, c.projectTitle.toLowerCase(), c);
        break;
      case "label":
        if (c.labels.length === 0) add("none", "No label", null, "~", c);
        for (const l of c.labels) add(`l${l.id}`, l.title, l.color, l.title.toLowerCase(), c);
        break;
      case "priority":
        add(`pr${c.priority}`, PRIORITY_LABELS[c.priority] ?? "None", null, -c.priority, c);
        break;
      case "status": {
        const [key, title, order] = c.done ? ["done", "Done", 3] : c.percent > 0 ? ["doing", "In progress", 1] : ["todo", "To do", 2];
        add(key, title, null, order, c);
        break;
      }
      case "assignee":
        if (c.assignees.length === 0) add("none", "Unassigned", null, "~", c);
        for (const a of c.assignees) add(`u${a.id}`, a.name, null, a.name.toLowerCase(), c);
        break;
      case "sprint": {
        const sprint = base.sprints.find((s) => s.id === c.sprintId);
        if (sprint) add(`s${sprint.id}`, sprint.name, sprint.color, sprint.start, c);
        else add("backlog", "Backlog", null, "~", c);
        break;
      }
      case "due": {
        const due = deadline(c);
        const d = due ? dayIn(tz, new Date(due)) : null;
        const weekEnd = addDays(today, 7);
        const [key, title, order] = !d
          ? ["none", "No date", 9]
          : d < today
            ? ["overdue", "Overdue", 0]
            : d === today
              ? ["today", "Today", 1]
              : d <= weekEnd
                ? ["week", "Next 7 days", 2]
                : ["later", "Later", 3];
        add(key, title, null, order, c);
        break;
      }
    }
  }
  return [...groups.values()]
    .sort((a, b) => (typeof a.order === "number" && typeof b.order === "number" ? a.order - b.order : String(a.order).localeCompare(String(b.order))))
    .map(({ order: _o, ...g }) => ({ ...g, tasks: g.tasks.sort(byUrgency) }));
}
