/**
 * Shared helpers for the core tools: input schemas, name resolution (labels, projects),
 * timezone-aware date handling, curated output views and the Vikunja filter builder.
 */
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { ToolContext } from "../../context.js";
import { VikunjaError } from "../../vikunja/client.js";
import type { VikunjaClient } from "../../vikunja/client.js";
import { dateOrNull, formatDuration, isSetDate, priorityName, priorityToApi, repeatModeName } from "../../vikunja/mappers.js";
import type { VComment, VLabel, VProject, VTask } from "../../vikunja/types.js";
import { failFrom } from "../respond.js";

// ---------------------------------------------------------------------------
// Errors and the guard every handler runs inside
// ---------------------------------------------------------------------------

/** A problem with what the model sent (as opposed to a Vikunja failure). Never retried. */
export class InputError extends Error {
  constructor(
    message: string,
    public next: string[] = [],
  ) {
    super(message);
    this.name = "InputError";
  }
}

/** Per-status recovery hints for one tool. `default` applies to every failure. */
export type ErrorHints = { default?: string[] } & Partial<Record<number, string[]>>;

export function pickHints(err: unknown, hints: ErrorHints): string[] {
  const out = [...(hints.default ?? [])];
  if (err instanceof InputError) out.push(...err.next);
  else if (err instanceof VikunjaError && err.status !== undefined) out.push(...(hints[err.status] ?? []));
  return out;
}

/** Runs a handler; any thrown error becomes a model-readable result with next steps. */
export async function guard(
  context: string,
  hints: ErrorHints,
  fn: () => Promise<CallToolResult>,
): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    return failFrom(err, context, pickHints(err, hints));
  }
}

// ---------------------------------------------------------------------------
// Input schemas shared by several tools
// ---------------------------------------------------------------------------

export const PRIORITY_INPUT_NAMES = ["unset", "none", "low", "medium", "normal", "high", "urgent", "do_now"] as const;

export const prioritySchema = z
  .union([z.enum(PRIORITY_INPUT_NAMES), z.number().int().min(0).max(5)])
  .describe(
    "Priority as a name (unset, low, medium, high, urgent, do_now) or the matching number 0-5. Omit to leave it unset; do NOT default to medium.",
  );

export const hexColorSchema = z
  .string()
  .regex(/^#?[0-9A-Fa-f]{6}$/, "Use a 6-digit hex color such as #FF5733");

export const idSchema = z.number().int().positive();

const dateField = (what: string) =>
  z
    .string()
    .describe(
      `${what} Accepts YYYY-MM-DD, a local date-time (2026-03-01T14:30, interpreted in the server timezone) or a full RFC3339 timestamp with offset. Empty string clears the date.`,
    );

const relativeReminderSchema = z.object({
  relative_period: z.number().int().describe("Seconds relative to the anchor date. -3600 = one hour before."),
  relative_to: z.enum(["due_date", "start_date", "end_date"]),
});

export const REPEAT_MODE_NAMES = ["default", "monthly", "from_current_date"] as const;

/** Task content fields shared by create and update. */
export const taskFields = {
  description: z
    .string()
    .max(20000)
    .optional()
    .describe("Task body in GFM Markdown. Stored as HTML by Vikunja; conversion is automatic."),
  due_date: dateField("Due date.").optional(),
  start_date: dateField("Start date. Use with end_date to block out time.").optional(),
  end_date: dateField("End date.").optional(),
  priority: prioritySchema.optional(),
  percent_done: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe("Progress in percent (0-100). The API stores 0-1; conversion is automatic."),
  labels: z
    .array(z.string())
    .optional()
    .describe("Label NAMES (not ids). Unknown names produce a warning; create them with vikunja_manage_label."),
  assignee_ids: z
    .array(idSchema)
    .optional()
    .describe("User ids to assign. Look them up with vikunja_find_users."),
  repeat_every: z
    .union([
      z.number().int().min(0),
      z.string().regex(/^\d+\s*(s|m|h|d|w|mo|y)$/i, 'Use seconds or a shorthand like "30m", "2h", "1d", "1w"'),
    ])
    .optional()
    .describe(
      'Recurrence interval: seconds, or shorthand like "30m", "2h", "1d", "1w". Marking the task done re-opens it with dates shifted forward. 0 turns recurrence off.',
    ),
  repeat_mode: z
    .enum(REPEAT_MODE_NAMES)
    .optional()
    .describe(
      "default = repeat by repeat_every; monthly = same day next month (ignores repeat_every); from_current_date = count from completion time.",
    ),
  reminders: z
    .array(z.union([z.string(), relativeReminderSchema]))
    .optional()
    .describe(
      "Reminders: either an absolute date string (same formats as due_date), or {relative_period, relative_to} where relative_period is seconds (negative = before).",
    ),
  color: hexColorSchema.optional().describe('Task color, hex (e.g. "#FF5733").'),
  is_favorite: z.boolean().optional().describe("Mark as favorite."),
};

// ---------------------------------------------------------------------------
// Dates and timezones
// ---------------------------------------------------------------------------

function safeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** Offset of `tz` from UTC, in minutes, at the given instant. */
export function tzOffsetMinutes(utcMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: safeZone(tz),
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** Wall-clock time in `tz` → UTC milliseconds (handles DST by re-checking the offset). */
function zonedToUtcMs(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const first = tzOffsetMinutes(guess, tz);
  let t = guess - first * 60000;
  const second = tzOffsetMinutes(t, tz);
  if (second !== first) t = guess - second * 60000;
  return t;
}

function toRfc3339(ms: number): string {
  return new Date(ms).toISOString().replace(/\.000Z$/, "Z");
}

export type DateRole = "start" | "due" | "end" | "reminder";

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const FLOATING = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Turns a date the model typed into the RFC3339 UTC timestamp Vikunja stores.
 *  - "2026-03-01": a calendar day. Due and end dates land on 23:59 in the configured
 *    timezone (so the task is not overdue until the day is over), start dates on 00:00.
 *  - "2026-03-01T14:30": wall-clock time in the configured timezone.
 *  - anything with Z or an offset is taken literally.
 * Empty string stays empty (it clears the date).
 */
export function normalizeDateInput(value: string, tz: string, role: DateRole = "due"): string {
  const v = value.trim();
  if (v === "") return "";
  let m = DATE_ONLY.exec(v);
  if (m) {
    const [h, mi] = role === "start" || role === "reminder" ? [role === "reminder" ? 9 : 0, 0] : [23, 59];
    return checked(zonedToUtcMs(+m[1], +m[2], +m[3], h, mi, 0, tz), v, m);
  }
  m = FLOATING.exec(v);
  if (m) return checked(zonedToUtcMs(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] ?? 0), tz), v, m);
  if (WITH_OFFSET.test(v)) {
    const ms = Date.parse(v.replace(" ", "T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    if (!Number.isNaN(ms)) return toRfc3339(ms);
  }
  throw new InputError(`Cannot parse date "${value}".`, [
    'Use YYYY-MM-DD, YYYY-MM-DDTHH:mm (server timezone) or a full RFC3339 timestamp such as 2026-03-01T14:30:00+01:00. Natural language like "tomorrow" must be converted to a date first.',
  ]);
}

function checked(ms: number, original: string, m: RegExpExecArray): string {
  // Reject impossible dates such as 2026-02-31 (Date.UTC would silently roll over).
  const probe = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (Number.isNaN(ms) || probe.getUTCMonth() !== +m[2] - 1 || probe.getUTCDate() !== +m[3]) {
    throw new InputError(`"${original}" is not a real calendar date.`);
  }
  return toRfc3339(ms);
}

/** Vikunja timestamp → ISO string in the configured timezone ("2026-03-01T23:59:00+01:00"), or null if unset. */
export function formatDateOut(value: unknown, tz: string): string | null {
  const iso = dateOrNull(value);
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const off = tzOffsetMinutes(ms, tz);
  const local = new Date(ms + off * 60000).toISOString().slice(0, 19);
  if (off === 0) return `${local}Z`;
  const sign = off < 0 ? "-" : "+";
  const abs = Math.abs(off);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** Applies timezone normalization to every date-ish field of a task input. */
export function normalizeTaskDates<T extends { due_date?: string; start_date?: string; end_date?: string; reminders?: unknown[] }>(
  input: T,
  tz: string,
): T {
  const out: Record<string, unknown> = { ...input };
  if (input.due_date !== undefined) out.due_date = normalizeDateInput(input.due_date, tz, "due");
  if (input.start_date !== undefined) out.start_date = normalizeDateInput(input.start_date, tz, "start");
  if (input.end_date !== undefined) out.end_date = normalizeDateInput(input.end_date, tz, "end");
  if (input.reminders !== undefined) {
    out.reminders = input.reminders.map((r) =>
      typeof r === "string" ? normalizeDateInput(r, tz, "reminder") : r,
    );
  }
  return out as T;
}

/** Percent (0-100) from the API's 0-1 fraction. */
export function percentOut(fraction: unknown): number {
  return Math.round((Number(fraction) || 0) * 100);
}

// ---------------------------------------------------------------------------
// Name resolution
// ---------------------------------------------------------------------------

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** Candidates that look like what the model typed: substring match or a small edit distance. */
export function closestNames(input: string, names: string[], limit = 3): string[] {
  const q = input.trim().toLowerCase();
  return names
    .map((name) => {
      const n = name.toLowerCase();
      const score = n.includes(q) || q.includes(n) ? 0 : editDistance(q, n);
      return { name, score };
    })
    .filter((c) => c.score <= Math.max(2, Math.floor(q.length / 3)))
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((c) => c.name);
}

export interface LabelResolution {
  ids: number[];
  unknown: string[];
  /** Ready-to-show sentence about names that did not resolve, with did-you-mean suggestions. */
  warning?: string;
}

/** Label names → ids (case-insensitive exact match). Unknown names are reported, never guessed. */
export async function resolveLabels(client: VikunjaClient, names: string[]): Promise<LabelResolution> {
  const labels = await client.getLabels(true);
  const byTitle = new Map(labels.map((l) => [l.title.trim().toLowerCase(), l]));
  const ids: number[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    const hit = byTitle.get(name.trim().toLowerCase());
    if (hit) {
      if (!ids.includes(hit.id)) ids.push(hit.id);
    } else unknown.push(name);
  }
  if (unknown.length === 0) return { ids, unknown };
  const parts = unknown.map((name) => {
    const close = closestNames(name, labels.map((l) => l.title));
    return close.length ? `"${name}" (did you mean ${close.map((c) => `"${c}"`).join(" or ")}?)` : `"${name}"`;
  });
  return {
    ids,
    unknown,
    warning: `Unknown label(s) ignored: ${parts.join(", ")}. Create missing labels with vikunja_manage_label, or pick from existing ones via vikunja_workspace_metadata.`,
  };
}

/** Project by title, identifier or unique partial title. Throws InputError with candidates otherwise. */
export async function resolveProject(client: VikunjaClient, nameOrIdentifier: string): Promise<VProject> {
  const projects = await client.getProjects(true);
  const q = nameOrIdentifier.trim().toLowerCase();
  const exact = projects.filter((p) => p.title.trim().toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    throw new InputError(`Several projects are called "${nameOrIdentifier}".`, [
      `Pass project_id instead. Candidates: ${exact.map((p) => `${p.title} (id ${p.id})`).join("; ")}`,
    ]);
  }
  const byIdentifier = projects.find((p) => p.identifier && p.identifier.toLowerCase() === q);
  if (byIdentifier) return byIdentifier;
  const partial = projects.filter((p) => p.title.toLowerCase().includes(q));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) {
    throw new InputError(`"${nameOrIdentifier}" matches several projects.`, [
      `Pass project_id of one of: ${partial.slice(0, 8).map((p) => `${p.title} (id ${p.id})`).join("; ")}`,
    ]);
  }
  const close = closestNames(nameOrIdentifier, projects.map((p) => p.title));
  throw new InputError(`No project named "${nameOrIdentifier}".`, [
    close.length
      ? `Did you mean: ${close.join(", ")}? Otherwise list all with vikunja_list_projects.`
      : "List projects with vikunja_list_projects or vikunja_workspace_metadata (quickLookup.projectIdByName).",
  ]);
}

const defaultProjects = new WeakMap<VikunjaClient, number | null>();

/** The user's configured default project (their inbox), or null if the token cannot read it. */
export async function defaultProjectId(client: VikunjaClient): Promise<number | null> {
  if (defaultProjects.has(client)) return defaultProjects.get(client) ?? null;
  let id: number | null = null;
  try {
    const user = await client.request<{ settings?: { default_project_id?: number } }>("GET", "/user");
    id = user?.settings?.default_project_id || null;
  } catch {
    id = null;
  }
  if (id) defaultProjects.set(client, id);
  return id;
}

// ---------------------------------------------------------------------------
// Curated views
// ---------------------------------------------------------------------------

export function projectView(p: VProject) {
  return {
    id: p.id,
    title: p.title,
    description: p.description || null,
    ...(p.identifier ? { identifier: p.identifier } : {}),
    color: p.hex_color ? `#${p.hex_color.replace(/^#/, "")}` : null,
    is_archived: p.is_archived ?? false,
    is_favorite: p.is_favorite ?? false,
    parent_project_id: p.parent_project_id || null,
  };
}

export function labelView(l: VLabel) {
  return {
    id: l.id,
    title: l.title,
    description: l.description || null,
    color: l.hex_color ? `#${String(l.hex_color).replace(/^#/, "")}` : null,
  };
}

export function commentView(c: VComment, tz: string) {
  return {
    id: c.id,
    comment: c.comment,
    author: c.author?.username ?? null,
    created: formatDateOut(c.created, tz),
  };
}

/** The shape models read. Priority and progress are shown in the units they write (names, percent). */
export function taskView(t: VTask & { comment_count?: number }, ctx: ToolContext, frontendUrl: string) {
  const tz = ctx.config.timezone;
  const view: Record<string, unknown> = {
    id: t.id,
    // Same number as in every view (#id). Vikunja's own identifier is a per-project index, which
    // would give one task two numbers in one conversation.
    identifier: `#${t.id}`,
    title: t.title,
    description: t.description || null,
    project_id: t.project_id,
    done: t.done,
    done_at: formatDateOut(t.done_at, tz),
    priority: priorityName(t.priority),
    priority_value: t.priority ?? 0,
    percent_done: percentOut(t.percent_done),
    due_date: formatDateOut(t.due_date, tz),
    start_date: formatDateOut(t.start_date, tz),
    end_date: formatDateOut(t.end_date, tz),
    labels: (t.labels ?? []).map((l) => ({ id: l.id, title: l.title })),
    assignees: (t.assignees ?? []).map((a) => ({ id: a.id, username: a.username })),
    is_favorite: t.is_favorite ?? false,
    url: `${frontendUrl}/tasks/${t.id}`,
  };

  if (t.repeat_after) {
    view.repeat = {
      every: formatDuration(t.repeat_after),
      every_seconds: t.repeat_after,
      mode: repeatModeName(t.repeat_mode),
    };
  }
  if (Array.isArray(t.reminders) && t.reminders.length > 0) {
    view.reminders = t.reminders.map((r) => ({
      ...(isSetDate(r.reminder) ? { reminder: formatDateOut(r.reminder, tz) } : {}),
      ...(r.relative_period ? { relative_period: r.relative_period } : {}),
      ...(r.relative_to ? { relative_to: r.relative_to } : {}),
    }));
  }
  if (t.comment_count) view.comment_count = t.comment_count;

  if (t.related_tasks && typeof t.related_tasks === "object") {
    const relations = Object.entries(t.related_tasks)
      .filter(([, list]) => Array.isArray(list) && list.length > 0)
      .map(([kind, list]) => ({
        relation_kind: kind,
        tasks: (list ?? []).map((rt) => ({ id: rt.id, title: rt.title, done: rt.done })),
      }));
    if (relations.length > 0) view.related_tasks = relations;
  }
  return view;
}

// ---------------------------------------------------------------------------
// Vikunja filter language
// ---------------------------------------------------------------------------

export interface TaskFilters {
  done?: boolean;
  priority?: string | number;
  priority_min?: string | number;
  priority_max?: string | number;
  due_date_from?: string;
  due_date_to?: string;
  start_date_from?: string;
  start_date_to?: string;
  percent_done_min?: number;
  percent_done_max?: number;
  assignees?: string[];
  raw_filter?: string;
}

/** Dates in a filter are quoted, except relative expressions (now, now-7d, now/w). */
function filterDate(value: string): string {
  const v = value.trim();
  return /^now/i.test(v) ? v : `'${v}'`;
}

/** Structured tool filters → one Vikunja filter expression (null when there is nothing to filter). */
export function buildFilterExpression(filters: TaskFilters = {}, labelIds: number[] = []): string | null {
  const parts: string[] = [];
  if (filters.done !== undefined) parts.push(`done = ${filters.done}`);

  const exact = priorityToApi(filters.priority);
  if (exact !== undefined) parts.push(`priority = ${exact}`);
  const min = priorityToApi(filters.priority_min);
  if (min !== undefined) parts.push(`priority >= ${min}`);
  const max = priorityToApi(filters.priority_max);
  if (max !== undefined) parts.push(`priority <= ${max}`);

  if (filters.due_date_from) parts.push(`due_date >= ${filterDate(filters.due_date_from)}`);
  if (filters.due_date_to) parts.push(`due_date <= ${filterDate(filters.due_date_to)}`);
  if (filters.start_date_from) parts.push(`start_date >= ${filterDate(filters.start_date_from)}`);
  if (filters.start_date_to) parts.push(`start_date <= ${filterDate(filters.start_date_to)}`);

  if (filters.percent_done_min !== undefined) parts.push(`percent_done >= ${filters.percent_done_min / 100}`);
  if (filters.percent_done_max !== undefined) parts.push(`percent_done <= ${filters.percent_done_max / 100}`);

  // The filter language needs label ids; names return 400.
  if (labelIds.length > 0) parts.push(`labels in ${labelIds.join(", ")}`);
  if (filters.assignees?.length) parts.push(`assignees in ${filters.assignees.join(", ")}`);
  if (filters.raw_filter) parts.push(`(${filters.raw_filter})`);

  return parts.length > 0 ? parts.join(" && ") : null;
}

export const FILTER_SYNTAX =
  "Vikunja filter language: fields done, priority, due_date, start_date, end_date, percent_done (0-1 in raw filters), labels, assignees, project, title, description. " +
  "Operators: =, !=, >, >=, <, <=, like, in. Combine with && and || and use parentheses. " +
  "Dates: 'YYYY-MM-DD' (quoted) or relative now, now-7d, now/d, now/w+1w. " +
  "Examples: done = false && priority >= 3 | due_date < now && done = false | labels in 4, 7 | title like 'invoice'.";
