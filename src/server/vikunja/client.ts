/**
 * Vikunja API client (/api/v2, Vikunja 2.x).
 *
 * Things about v2 that shape this module:
 *  - lists come in an envelope { items, total, page, per_page, total_pages }
 *  - create is POST, update is PATCH with application/merge-patch+json
 *  - merge-patch drops query parameters, so the Markdown format goes in the X-Vikunja-Format header
 *  - there is a global GET /tasks with server-side filtering (Vikunja filter language)
 *  - `labels` in a task payload is ignored on create/update; labels are attached one by one
 *
 * Exception: project user search uses /api/v1/projects/{id}/projectusers, because the v2
 * search endpoint rejects API tokens with 401 and /projects/{id}/users omits the owner.
 */
import { logger } from "../logger.js";
import { parseDuration, priorityToApi, repeatModeToApi } from "./mappers.js";
import type { Page, VBucket, VComment, VLabel, VProject, VProjectView, VTask, VUser } from "./types.js";

export class VikunjaError extends Error {
  constructor(
    message: string,
    public status?: number,
    public vikunjaCode?: number,
    public body?: unknown,
  ) {
    super(message);
    this.name = "VikunjaError";
  }
}

type Query = Record<string, string | number | boolean | undefined | null | Array<string | number>>;

interface RequestOptions {
  query?: Query;
  body?: unknown;
  headers?: Record<string, string>;
  legacy?: boolean;
}

const MERGE_PATCH_MARKDOWN = {
  "Content-Type": "application/merge-patch+json",
  "X-Vikunja-Format": "markdown",
};

/** Task fields the tools accept, in tool units (percent 0-100, priority names, "2w" durations). */
export interface TaskInput {
  title?: string;
  description?: string;
  done?: boolean;
  due_date?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  priority?: string | number;
  percent_done?: number;
  color?: string;
  is_favorite?: boolean;
  project_id?: number;
  /** Label ids (names are resolved by the caller). */
  label_ids?: number[];
  assignee_ids?: number[];
  repeat_every?: string | number;
  repeat_mode?: string | number;
  reminders?: Array<string | { reminder?: string; relative_period?: number; relative_to?: string }>;
}

const NULL_DATE = "0001-01-01T00:00:00Z";

/** Builds a v2 task payload. Fields that are not given are omitted so PATCH stays partial. */
export function buildTaskPayload(input: TaskInput): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  if (input.title !== undefined) payload.title = input.title;
  if (input.description !== undefined) payload.description = input.description;
  if (input.done !== undefined) payload.done = input.done;
  for (const key of ["due_date", "start_date", "end_date"] as const) {
    if (input[key] !== undefined) payload[key] = input[key] === null || input[key] === "" ? NULL_DATE : input[key];
  }
  if (input.color !== undefined) payload.hex_color = String(input.color).replace(/^#/, "");
  if (input.is_favorite !== undefined) payload.is_favorite = input.is_favorite;
  if (input.project_id !== undefined) payload.project_id = input.project_id;

  const priority = priorityToApi(input.priority);
  if (priority !== undefined) payload.priority = priority;

  // The API stores progress as 0-1; tools speak percent.
  if (input.percent_done !== undefined && input.percent_done !== null) {
    payload.percent_done = Math.min(1, Math.max(0, Number(input.percent_done) / 100));
  }

  const repeat = parseDuration(input.repeat_every);
  if (repeat !== undefined) payload.repeat_after = repeat;
  if (input.repeat_every === 0 || input.repeat_every === "0") payload.repeat_after = 0;
  const repeatMode = repeatModeToApi(input.repeat_mode);
  if (repeatMode !== undefined) payload.repeat_mode = repeatMode;

  if (input.reminders !== undefined) {
    payload.reminders = (input.reminders ?? []).map((r) =>
      typeof r === "string"
        ? { reminder: r }
        : {
            ...(r.reminder ? { reminder: r.reminder } : {}),
            ...(r.relative_period !== undefined ? { relative_period: r.relative_period } : {}),
            ...(r.relative_to ? { relative_to: r.relative_to } : {}),
          },
    );
  }
  if (input.assignee_ids !== undefined) {
    payload.assignees = (input.assignee_ids ?? []).map((id) => ({ id }));
  }
  return payload;
}

function unwrap<T>(data: unknown): Page<T> {
  if (Array.isArray(data)) {
    return { items: data as T[], total: data.length, page: 1, per_page: data.length, total_pages: 1 };
  }
  const d = (data ?? {}) as Partial<Page<T>>;
  return {
    items: d.items ?? [],
    total: d.total ?? 0,
    page: d.page ?? 1,
    per_page: d.per_page ?? 0,
    total_pages: d.total_pages ?? 0,
  };
}

interface CacheEntry {
  value: unknown;
  expires: number;
}

export class VikunjaClient {
  private cache = new Map<string, CacheEntry>();

  constructor(
    public readonly baseUrl: string,
    private token: string,
    private opts: { timeoutMs?: number; retries?: number; fetchImpl?: typeof fetch } = {},
  ) {}

  // ---------- HTTP ----------

  private url(path: string, query?: Query, legacy = false): string {
    const u = new URL(`${this.baseUrl}/api/${legacy ? "v1" : "v2"}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null || value === "") continue;
      // Vikunja expects repeated keys (sort_by=a&sort_by=b), not sort_by[]=a.
      if (Array.isArray(value)) value.forEach((v) => u.searchParams.append(key, String(v)));
      else u.searchParams.set(key, String(value));
    }
    return u.toString();
  }

  async request<T = unknown>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const retries = method === "GET" ? (this.opts.retries ?? 2) : 0;
    const url = this.url(path, options.query, options.legacy);
    let attempt = 0;
    for (;;) {
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/json",
            ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
            ...options.headers,
          },
          body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
        });
      } catch (err) {
        if (attempt < retries) {
          attempt++;
          await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
          continue;
        }
        const reason = (err as Error).name === "TimeoutError" ? "timed out" : (err as Error).message;
        throw new VikunjaError(`Could not reach Vikunja at ${this.baseUrl}: ${reason}`);
      }

      if (response.status >= 500 && attempt < retries) {
        attempt++;
        await new Promise((r) => setTimeout(r, 300 * 2 ** attempt));
        continue;
      }

      const text = await response.text();
      let data: unknown = undefined;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!response.ok) {
        // v1 errors: { code, message }; v2 errors (RFC 9457): { title, status, detail, errors? }.
        const body = data as { message?: string; code?: number; detail?: string; title?: string; errors?: { message?: string }[] } | undefined;
        const detail = typeof body === "object" ? body?.message || body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || body?.detail || body?.title : undefined;
        const message = detail || response.statusText;
        logger.debug("Vikunja error", { method, path, status: response.status, message });
        throw new VikunjaError(`HTTP ${response.status}: ${message}`, response.status, body?.code, data);
      }
      return data as T;
    }
  }

  private async all<T>(path: string, query: Query = {}, maxPages = 20): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const env = unwrap<T>(await this.request("GET", path, { query: { ...query, page, per_page: 1000 } }));
      items.push(...env.items);
      if (items.length >= env.total || env.items.length === 0) break;
    }
    return items;
  }

  private cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return Promise.resolve(hit.value as T);
    return load().then((value) => {
      this.cache.set(key, { value, expires: Date.now() + ttlMs });
      return value;
    });
  }

  invalidate(prefix: string) {
    for (const key of this.cache.keys()) if (key.startsWith(prefix)) this.cache.delete(key);
  }

  // ---------- Server ----------

  async info(): Promise<{ version: string; frontend_url?: string }> {
    return this.request("GET", "/info");
  }

  /** Base URL of the Vikunja web app, used for "open in Vikunja" links. */
  async frontendUrl(): Promise<string> {
    return this.cached("info:frontend", 60 * 60_000, async () => {
      try {
        const info = await this.info();
        return (info.frontend_url || this.baseUrl).replace(/\/+$/, "");
      } catch {
        return this.baseUrl;
      }
    });
  }

  // ---------- Projects ----------

  getProjects(useCache = true): Promise<VProject[]> {
    if (!useCache) this.invalidate("projects");
    return this.cached("projects", 60_000, () => this.all<VProject>("/projects", { format: "markdown" }));
  }

  getProject(id: number): Promise<VProject> {
    return this.request("GET", `/projects/${id}`, { query: { format: "markdown" } });
  }

  async createProject(input: { title: string; description?: string; color?: string; parent_project_id?: number }) {
    const body: Record<string, unknown> = { title: input.title };
    if (input.description !== undefined) body.description = input.description;
    if (input.color !== undefined) body.hex_color = input.color.replace(/^#/, "");
    if (input.parent_project_id !== undefined) body.parent_project_id = input.parent_project_id;
    const project = await this.request<VProject>("POST", "/projects", { body, query: { format: "markdown" } });
    this.invalidate("projects");
    return project;
  }

  async updateProject(
    id: number,
    input: {
      title?: string;
      description?: string;
      color?: string;
      is_archived?: boolean;
      is_favorite?: boolean;
      parent_project_id?: number;
    },
  ) {
    const body: Record<string, unknown> = {};
    for (const key of ["title", "description", "is_archived", "is_favorite", "parent_project_id"] as const) {
      if (input[key] !== undefined) body[key] = input[key];
    }
    if (input.color !== undefined) body.hex_color = input.color.replace(/^#/, "");
    const project = await this.request<VProject>("PATCH", `/projects/${id}`, { body, headers: MERGE_PATCH_MARKDOWN });
    this.invalidate("projects");
    return project;
  }

  async deleteProject(id: number) {
    await this.request("DELETE", `/projects/${id}`);
    this.invalidate("projects");
    this.invalidate(`views:${id}`);
  }

  // ---------- Views & buckets ----------

  getViews(projectId: number): Promise<VProjectView[]> {
    return this.cached(`views:${projectId}`, 5 * 60_000, () => this.all<VProjectView>(`/projects/${projectId}/views`));
  }

  async getKanbanView(projectId: number): Promise<VProjectView | undefined> {
    const views = await this.getViews(projectId);
    return views.filter((v) => v.view_kind === "kanban").sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
  }

  /** Buckets of a kanban view, each with its tasks. */
  async getBucketsWithTasks(projectId: number, viewId: number, query: Query = {}): Promise<VBucket[]> {
    const env = unwrap<VBucket>(
      await this.request("GET", `/projects/${projectId}/views/${viewId}/buckets/tasks`, {
        query: { format: "markdown", per_page: 1000, ...query },
      }),
    );
    return env.items;
  }

  async getBuckets(projectId: number, viewId: number): Promise<VBucket[]> {
    return this.all<VBucket>(`/projects/${projectId}/views/${viewId}/buckets`);
  }

  async createBucket(projectId: number, viewId: number, input: { title: string; limit?: number; position?: number }) {
    return this.request<VBucket>("POST", `/projects/${projectId}/views/${viewId}/buckets`, { body: input });
  }

  /** Moves a task into a bucket. Moving into the view's done bucket marks the task done (and back). */
  async moveTaskToBucket(projectId: number, viewId: number, bucketId: number, taskId: number) {
    return this.request("PUT", `/projects/${projectId}/views/${viewId}/buckets/${bucketId}/tasks`, {
      body: { task_id: taskId },
    });
  }

  async setTaskPosition(taskId: number, viewId: number, position: number) {
    return this.request("PUT", `/tasks/${taskId}/position`, {
      body: { task_id: taskId, project_view_id: viewId, position },
    });
  }

  // ---------- Labels ----------

  getLabels(useCache = true): Promise<VLabel[]> {
    if (!useCache) this.invalidate("labels");
    return this.cached("labels", 60_000, () => this.all<VLabel>("/labels", { format: "markdown" }));
  }

  async createLabel(input: { title: string; description?: string; color?: string }) {
    const body: Record<string, unknown> = { title: input.title };
    if (input.description !== undefined) body.description = input.description;
    if (input.color !== undefined) body.hex_color = input.color.replace(/^#/, "");
    const label = await this.request<VLabel>("POST", "/labels", { body, query: { format: "markdown" } });
    this.invalidate("labels");
    return label;
  }

  async updateLabel(id: number, input: { title?: string; description?: string; color?: string }) {
    const body: Record<string, unknown> = {};
    if (input.title !== undefined) body.title = input.title;
    if (input.description !== undefined) body.description = input.description;
    if (input.color !== undefined) body.hex_color = input.color.replace(/^#/, "");
    const label = await this.request<VLabel>("PATCH", `/labels/${id}`, { body, headers: MERGE_PATCH_MARKDOWN });
    this.invalidate("labels");
    return label;
  }

  async deleteLabel(id: number) {
    await this.request("DELETE", `/labels/${id}`);
    this.invalidate("labels");
  }

  // ---------- Tasks ----------

  async getTasks(
    options: {
      project_id?: number;
      filter?: string;
      search?: string;
      sort_by?: string[];
      order_by?: string[];
      expand?: string[];
      page?: number;
      per_page?: number;
      filter_include_nulls?: boolean;
      filter_timezone?: string;
    } = {},
  ): Promise<Page<VTask>> {
    const path = options.project_id ? `/projects/${options.project_id}/tasks` : "/tasks";
    return unwrap<VTask>(
      await this.request("GET", path, {
        query: {
          format: "markdown",
          page: options.page ?? 1,
          per_page: Math.min(options.per_page ?? 50, 1000),
          filter: options.filter,
          q: options.search,
          sort_by: options.sort_by,
          order_by: options.order_by,
          expand: options.expand,
          filter_include_nulls: options.filter_include_nulls,
          filter_timezone: options.filter_timezone,
        },
      }),
    );
  }

  /** Every task matching a filter (all pages). Use for views, not for model-facing lists. */
  async getAllTasks(options: { project_id?: number; filter?: string; filter_timezone?: string; expand?: string[] } = {}) {
    const path = options.project_id ? `/projects/${options.project_id}/tasks` : "/tasks";
    return this.all<VTask>(path, {
      format: "markdown",
      filter: options.filter,
      filter_timezone: options.filter_timezone,
      expand: options.expand,
    });
  }

  getTask(id: number, expand?: string[]): Promise<VTask> {
    return this.request("GET", `/tasks/${id}`, { query: { format: "markdown", expand } });
  }

  async getTaskLabelIds(taskId: number): Promise<number[]> {
    const env = unwrap<VLabel>(await this.request("GET", `/tasks/${taskId}/labels`, { query: { per_page: 1000 } }));
    return env.items.map((l) => l.id);
  }

  /**
   * Sets the exact label set of a task. The bulk endpoint is often unavailable to API
   * tokens (401), so the difference is applied one call at a time.
   */
  async setTaskLabels(taskId: number, labelIds: number[]) {
    const current = await this.getTaskLabelIds(taskId);
    const target = [...new Set(labelIds)];
    const toAdd = target.filter((id) => !current.includes(id));
    const toRemove = current.filter((id) => !target.includes(id));
    // Sequential on purpose: parallel writes make Vikunja on SQLite fail with HTTP 500 (database locked).
    for (const id of toAdd) await this.request("POST", `/tasks/${taskId}/labels`, { body: { label_id: id } });
    for (const id of toRemove) await this.request("DELETE", `/tasks/${taskId}/labels/${id}`);
    return target;
  }

  async addTaskLabel(taskId: number, labelId: number) {
    const current = await this.getTaskLabelIds(taskId);
    if (!current.includes(labelId)) {
      await this.request("POST", `/tasks/${taskId}/labels`, { body: { label_id: labelId } });
    }
  }

  async removeTaskLabel(taskId: number, labelId: number) {
    try {
      await this.request("DELETE", `/tasks/${taskId}/labels/${labelId}`);
    } catch (err) {
      if ((err as VikunjaError).status !== 404) throw err;
    }
  }

  async createTask(projectId: number, input: TaskInput): Promise<VTask> {
    const body = buildTaskPayload(input);
    delete body.project_id;
    const task = await this.request<VTask>("POST", `/projects/${projectId}/tasks`, {
      body,
      query: { format: "markdown" },
    });
    if (input.label_ids?.length) {
      await this.setTaskLabels(task.id, input.label_ids);
      return this.getTask(task.id);
    }
    return task;
  }

  async updateTask(taskId: number, input: TaskInput): Promise<VTask> {
    const body = buildTaskPayload(input);
    let task: VTask | undefined;
    if (Object.keys(body).length > 0) {
      task = await this.request<VTask>("PATCH", `/tasks/${taskId}`, { body, headers: MERGE_PATCH_MARKDOWN });
    }
    if (input.label_ids !== undefined) {
      await this.setTaskLabels(taskId, input.label_ids);
      task = undefined;
    }
    return task ?? this.getTask(taskId);
  }

  async deleteTask(taskId: number) {
    await this.request("DELETE", `/tasks/${taskId}`);
  }

  duplicateTask(taskId: number): Promise<VTask> {
    return this.request("POST", `/tasks/${taskId}/duplicate`, { body: {} });
  }

  /** Vikunja writes only the fields listed in `fields`, reading values from `values`. */
  async bulkUpdateTasks(taskIds: number[], input: TaskInput) {
    const values = buildTaskPayload(input);
    const fields = Object.keys(values);
    if (fields.length === 0) throw new Error("No fields to update");
    const data = await this.request<{ tasks?: unknown }>("PUT", "/tasks/bulk", {
      body: { task_ids: taskIds, fields, values },
      query: { format: "markdown" },
    });
    return { updated: taskIds.length, fields, tasks: unwrap<VTask>(data?.tasks ?? data).items };
  }

  // ---------- Comments ----------

  async getComments(taskId: number, perPage = 50): Promise<VComment[]> {
    const env = unwrap<VComment>(
      await this.request("GET", `/tasks/${taskId}/comments`, {
        query: { format: "markdown", per_page: perPage, order_by: "asc" },
      }),
    );
    return env.items;
  }

  createComment(taskId: number, comment: string): Promise<VComment> {
    return this.request("POST", `/tasks/${taskId}/comments`, { body: { comment }, query: { format: "markdown" } });
  }

  // ---------- Relations ----------

  createRelation(taskId: number, kind: string, otherTaskId: number) {
    return this.request("POST", `/tasks/${taskId}/relations`, {
      body: { relation_kind: kind, other_task_id: otherTaskId },
    });
  }

  async deleteRelation(taskId: number, kind: string, otherTaskId: number) {
    await this.request("DELETE", `/tasks/${taskId}/relations/${kind}/${otherTaskId}`);
  }

  // ---------- Users ----------

  async searchProjectUsers(projectId: number, query = ""): Promise<VUser[]> {
    const data = await this.request<VUser[] | null>("GET", `/projects/${projectId}/projectusers`, {
      query: { s: query },
      legacy: true,
    });
    return data ?? [];
  }

  async countTasks(filter: string, timezone?: string): Promise<number> {
    const env = await this.getTasks({ filter, per_page: 1, filter_timezone: timezone });
    return env.total;
  }
}
