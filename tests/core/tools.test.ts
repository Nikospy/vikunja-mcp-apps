import { describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { VikunjaClient } from "../../src/server/vikunja/client.js";
import { CORE_TOOL_NAMES, registerCoreTools } from "../../src/server/tools/core/index.js";
import {
  buildFilterExpression,
  closestNames,
  formatDateOut,
  normalizeDateInput,
} from "../../src/server/tools/core/helpers.js";
import { INFO, apiTask, envelope, makeFetch, makeTools, testConfig, type Router } from "./harness.js";

const LABELS = [
  { id: 1, title: "Bug" },
  { id: 2, title: "Feature Request" },
];

/** A fake Vikunja that remembers the last created/updated task body. */
function taskRouter(extra: Router = () => undefined): Router {
  return (c) => {
    const custom = extra(c);
    if (custom) return custom;
    if (c.path === "/info") return { json: INFO };
    if (c.path === "/user") return { json: { settings: { default_project_id: 7 } } };
    if (c.path === "/labels" && c.method === "GET") return { json: envelope(LABELS) };
    if (c.path === "/projects" && c.method === "GET")
      return { json: envelope([{ id: 1, title: "Home", identifier: "HOME" }, { id: 2, title: "Work Stuff" }, { id: 3, title: "Work Admin" }]) };
    const create = c.path.match(/^\/projects\/(\d+)\/tasks$/);
    if (create && c.method === "POST") return { json: apiTask({ id: 55, project_id: Number(create[1]), ...c.body }) };
    if (c.path.match(/^\/tasks\/\d+\/labels$/) && c.method === "GET") return { json: envelope([]) };
    if (c.path.match(/^\/tasks\/\d+\/labels$/) && c.method === "POST") return { json: {} };
    const one = c.path.match(/^\/tasks\/(\d+)$/);
    if (one && c.method === "GET") return { json: apiTask({ id: Number(one[1]), labels: LABELS.slice(0, 1) }) };
    if (c.method === "DELETE") return { status: 200, json: {} };
    if (one && c.method === "PATCH") return { json: apiTask({ id: Number(one[1]), ...c.body }) };
    return undefined;
  };
}

describe("registration", () => {
  it("registers all 16 tools with a real McpServer and valid JSON schemas", () => {
    const server = new McpServer({ name: "t", version: "0" });
    const { fetchImpl } = makeFetch(() => undefined);
    const config = testConfig();
    registerCoreTools(server, { client: new VikunjaClient(config.vikunjaUrl, "t", { fetchImpl }), config });
    expect(CORE_TOOL_NAMES).toHaveLength(16);

    const { tools } = makeTools(() => undefined);
    expect([...tools.keys()].sort()).toEqual([...CORE_TOOL_NAMES].sort());
    for (const [name, t] of tools) {
      expect(() => z.toJSONSchema(t.config.inputSchema), name).not.toThrow();
      expect(t.config.description, name).toBeTruthy();
      expect(t.config.annotations, name).toBeDefined();
    }
  });

  it("sets annotations that match each tool's behaviour", () => {
    const { tools } = makeTools(() => undefined);
    const ann = (n: string) => tools.get(n)!.config.annotations!;
    for (const n of ["vikunja_workspace_metadata", "vikunja_list_projects", "vikunja_list_tasks", "vikunja_get_task", "vikunja_find_users"]) {
      expect(ann(n).readOnlyHint, n).toBe(true);
    }
    for (const n of ["vikunja_delete_project", "vikunja_delete_task"]) expect(ann(n).destructiveHint, n).toBe(true);
    for (const n of ["vikunja_create_task", "vikunja_create_project", "vikunja_add_comment", "vikunja_duplicate_task"]) {
      expect(ann(n).idempotentHint, n).toBe(false);
      expect(ann(n).destructiveHint, n).toBe(false);
    }
    for (const n of ["vikunja_update_task", "vikunja_update_project", "vikunja_bulk_update_tasks"]) {
      expect(ann(n).idempotentHint, n).toBe(true);
      expect(ann(n).destructiveHint, n).toBe(false);
    }
  });
});

describe("label-name resolution", () => {
  it("resolves names case-insensitively, attaches ids and warns with a suggestion for unknown names", async () => {
    const { call, calls } = makeTools(taskRouter());
    const r = await call("vikunja_create_task", {
      title: "Fix it",
      project_id: 1,
      labels: ["bug", "feature requst", "nothing-like-it"],
    });
    expect(r.isError).toBe(false);
    const attach = calls.filter((c) => c.method === "POST" && /\/tasks\/55\/labels$/.test(c.path));
    expect(attach.map((c) => c.body)).toEqual([{ label_id: 1 }]);
    const warning = r.json.next.find((n: string) => n.startsWith("Unknown label"));
    expect(warning).toContain('"feature requst" (did you mean "Feature Request"?)');
    expect(warning).toContain('"nothing-like-it"');
    expect(warning).toContain("vikunja_manage_label");
  });

  it("does not touch labels on update when no name resolves", async () => {
    const { call, calls } = makeTools(taskRouter());
    const r = await call("vikunja_update_task", { id: 10, labels: ["ghost"] });
    expect(r.isError).toBe(true);
    expect(calls.some((c) => c.path.includes("/labels") && c.method !== "GET")).toBe(false);
    expect(r.json.next.join(" ")).toContain("Unknown label");
  });

  it("clears labels with an empty array", async () => {
    const { call, calls } = makeTools(
      taskRouter((c) => (c.path === "/tasks/10/labels" && c.method === "GET" ? { json: envelope([LABELS[0]]) } : undefined)),
    );
    const r = await call("vikunja_update_task", { id: 10, labels: [] });
    expect(r.isError).toBe(false);
    expect(calls.some((c) => c.method === "DELETE" && c.path === "/tasks/10/labels/1")).toBe(true);
  });

  it("filters list_tasks by label name using ids, and short-circuits when none exist", async () => {
    const { call, calls } = makeTools(taskRouter((c) => (c.path === "/tasks" ? { json: envelope([apiTask()]) } : undefined)));
    const hit = await call("vikunja_list_tasks", { filters: { labels: ["Bug", "Feature Request"], done: false } });
    expect(hit.isError).toBe(false);
    const q = calls.find((c) => c.path === "/tasks")!.query;
    expect(q.get("filter")).toBe("done = false && labels in 1, 2");

    const before = calls.length;
    const miss = await call("vikunja_list_tasks", { filters: { labels: ["zzz"] } });
    expect(miss.json.count).toBe(0);
    expect(calls.slice(before).some((c) => c.path === "/tasks")).toBe(false);
  });
});

describe("project resolution", () => {
  it("resolves by name or identifier, rejects ambiguous partials with candidates, and falls back to the default project", async () => {
    const { call } = makeTools(taskRouter());
    expect((await call("vikunja_create_task", { title: "a", project_name: "home" })).json.project_id).toBe(1);
    expect((await call("vikunja_create_task", { title: "a", project_name: "HOME" })).json.project_id).toBe(1);
    const amb = await call("vikunja_create_task", { title: "a", project_name: "work" });
    expect(amb.isError).toBe(true);
    expect(amb.json.next.join(" ")).toContain("Work Stuff (id 2)");
    const none = await call("vikunja_create_task", { title: "a", project_name: "Hom" });
    expect(none.json.project_id).toBe(1); // unique partial
    const dflt = await call("vikunja_create_task", { title: "a" });
    expect(dflt.json.project_id).toBe(7);
    expect(dflt.json.next.join(" ")).toContain("default project (id 7)");
    const both = await call("vikunja_create_task", { title: "a", project_id: 1, project_name: "Home" });
    expect(both.isError).toBe(true);
  });
});

describe("priority, percent and date conversions", () => {
  it("sends API units and returns tool units", async () => {
    const { call, calls } = makeTools(taskRouter());
    const r = await call("vikunja_create_task", {
      title: "Ship",
      project_id: 1,
      priority: "high",
      percent_done: 50,
      due_date: "2026-07-10",
      repeat_every: "2w",
      repeat_mode: "from_current_date",
    });
    const body = calls.find((c) => c.method === "POST" && c.path === "/projects/1/tasks")!.body;
    expect(body.priority).toBe(3);
    expect(body.percent_done).toBe(0.5);
    expect(body.repeat_after).toBe(1209600);
    expect(body.repeat_mode).toBe(2);
    // 2026-07-10 23:59 in Europe/Warsaw (UTC+2 in July)
    expect(body.due_date).toBe("2026-07-10T21:59:00Z");

    expect(r.json.priority).toBe("high");
    expect(r.json.priority_value).toBe(3);
    expect(r.json.percent_done).toBe(50);
    expect(r.json.due_date).toBe("2026-07-10T23:59:00+02:00");
    expect(r.json.start_date).toBeNull();
    expect(r.json.repeat).toEqual({ every: "2w", every_seconds: 1209600, mode: "from_current_date" });
  });

  it("accepts numeric priority, converts percent fractions back, and hides the zero date", async () => {
    const { call } = makeTools(taskRouter((c) => (c.path === "/tasks/10" && c.method === "GET" ? { json: apiTask({ priority: 5, percent_done: 0.333 }) } : undefined)));
    const r = await call("vikunja_get_task", { id: 10, include_comments: false });
    expect(r.json.priority).toBe("do_now");
    expect(r.json.percent_done).toBe(33);
    expect(r.json.due_date).toBeNull();
    await expect(call("vikunja_create_task", { title: "x", priority: 9 })).rejects.toThrow();
    await expect(call("vikunja_create_task", { title: "x", percent_done: 101 })).rejects.toThrow();
  });

  it("normalizes dates in the configured timezone", () => {
    expect(normalizeDateInput("2026-01-15", "Europe/Warsaw", "due")).toBe("2026-01-15T22:59:00Z");
    expect(normalizeDateInput("2026-01-15", "Europe/Warsaw", "start")).toBe("2026-01-14T23:00:00Z");
    expect(normalizeDateInput("2026-03-01T14:30", "America/New_York")).toBe("2026-03-01T19:30:00Z");
    expect(normalizeDateInput("2026-07-01T14:30", "America/New_York")).toBe("2026-07-01T18:30:00Z");
    expect(normalizeDateInput("2026-03-01T14:30:00+01:00", "Asia/Tokyo")).toBe("2026-03-01T13:30:00Z");
    expect(normalizeDateInput("2026-03-01T14:30:00Z", "Asia/Tokyo")).toBe("2026-03-01T14:30:00Z");
    expect(normalizeDateInput("", "UTC")).toBe("");
    expect(() => normalizeDateInput("tomorrow", "UTC")).toThrow(/Cannot parse date/);
    expect(() => normalizeDateInput("2026-02-31", "UTC")).toThrow(/not a real calendar date/);
    // DST gap day in Warsaw (2026-03-29): 12:00 local is already UTC+2.
    expect(normalizeDateInput("2026-03-29T12:00", "Europe/Warsaw")).toBe("2026-03-29T10:00:00Z");
    expect(formatDateOut("2026-03-01T22:59:00Z", "Europe/Warsaw")).toBe("2026-03-01T23:59:00+01:00");
    expect(formatDateOut("2026-03-01T22:59:00Z", "UTC")).toBe("2026-03-01T22:59:00Z");
    expect(formatDateOut("0001-01-01T00:00:00Z", "UTC")).toBeNull();
  });

  it("turns unparseable dates into an actionable error before any request", async () => {
    const { call, calls } = makeTools(taskRouter());
    const r = await call("vikunja_create_task", { title: "x", project_id: 1, due_date: "next friday" });
    expect(r.isError).toBe(true);
    expect(r.json.next.join(" ")).toContain("YYYY-MM-DD");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("error to hint mapping", () => {
  it("maps 404 on get_task to concrete next steps", async () => {
    const { call } = makeTools(() => ({ status: 404, json: { message: "Task does not exist", code: 4002 } }));
    const r = await call("vikunja_get_task", { id: 999 });
    expect(r.isError).toBe(true);
    expect(r.json.code).toBe("http_404");
    expect(r.json.error).toContain("vikunja_get_task");
    expect(r.json.next.join(" ")).toContain("vikunja_list_tasks");
  });

  it("maps 400 on list_tasks to a raw_filter hint and 401 on find_users to the assignee-id fallback", async () => {
    const bad = makeTools((c) => (c.path === "/tasks" ? { status: 400, json: { message: "invalid filter" } } : undefined));
    const r1 = await bad.call("vikunja_list_tasks", { filters: { raw_filter: "done =" } });
    expect(r1.json.next.join(" ")).toContain("raw_filter");

    const noScope = makeTools(() => ({ status: 401, json: { message: "invalid token" } }));
    const r2 = await noScope.call("vikunja_find_users", { project_id: 1 });
    expect(r2.json.code).toBe("http_401");
    expect(r2.json.next.join(" ")).toContain("raw user ids");
  });

  it("reports an unreachable server", async () => {
    const config = testConfig();
    const client = new VikunjaClient(config.vikunjaUrl, "t", {
      retries: 0,
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const { tools } = makeTools(() => undefined);
    const server = { registerTool: (n: string, c: any, cb: any) => void tools.set(n, { config: c, cb }) } as unknown as McpServer;
    registerCoreTools(server, { client, config });
    const res = await tools.get("vikunja_list_projects")!.cb({}, {});
    expect(res.isError).toBe(true);
    const body = JSON.parse((res.content[0] as any).text);
    expect(body.code).toBe("unreachable");
    expect(body.next.join(" ")).toContain("VIKUNJA_URL");
  });

  it("refuses unconfirmed deletes without calling the API and explains how to proceed", async () => {
    const { call, calls } = makeTools(taskRouter());
    for (const [tool, alt] of [["vikunja_delete_task", "done=true"], ["vikunja_delete_project", "is_archived=true"]] as const) {
      const r = await call(tool, { id: 3, confirm: false });
      expect(r.isError).toBe(true);
      expect(r.json.next.join(" ")).toContain("confirm=true");
      expect(r.json.next.join(" ")).toContain(alt);
    }
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    const ok = await call("vikunja_delete_task", { id: 3, confirm: true });
    expect(ok.json.deleted).toBe(true);
  });

  it("rejects empty updates before any write", async () => {
    const { call, calls } = makeTools(taskRouter());
    expect((await call("vikunja_update_task", { id: 1 })).isError).toBe(true);
    expect((await call("vikunja_update_project", { id: 1 })).isError).toBe(true);
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });
});

describe("bulk update", () => {
  it("writes only the given fields, in API units, once", async () => {
    const { call, calls } = makeTools(taskRouter((c) => (c.path === "/tasks/bulk" ? { json: { tasks: [apiTask({ id: 1 }), apiTask({ id: 2 })] } } : undefined)));
    const r = await call("vikunja_bulk_update_tasks", {
      task_ids: [1, 2, 2],
      updates: { done: true, priority: "urgent", percent_done: 100, due_date: "2026-05-05T09:00" },
    });
    expect(r.isError).toBe(false);
    const put = calls.filter((c) => c.path === "/tasks/bulk");
    expect(put).toHaveLength(1);
    expect(put[0].method).toBe("PUT");
    expect(put[0].body.task_ids).toEqual([1, 2]);
    expect(put[0].body.fields.sort()).toEqual(["done", "due_date", "percent_done", "priority"]);
    expect(put[0].body.values).toEqual({ done: true, priority: 4, percent_done: 1, due_date: "2026-05-05T07:00:00Z" });
    expect(r.json).toMatchObject({ updated: 2, task_ids: [1, 2] });
  });

  it("fails fast on empty updates and rejects more than 100 ids", async () => {
    const { call, calls } = makeTools(taskRouter());
    const r = await call("vikunja_bulk_update_tasks", { task_ids: [1], updates: {} });
    expect(r.isError).toBe(true);
    expect(calls).toHaveLength(0);
    await expect(call("vikunja_bulk_update_tasks", { task_ids: Array.from({ length: 101 }, (_, i) => i + 1), updates: { done: true } })).rejects.toThrow();
  });

  it("maps a 403 to the update-individually hint", async () => {
    const { call } = makeTools((c) => (c.path === "/tasks/bulk" ? { status: 403, json: { message: "forbidden" } } : undefined));
    const r = await call("vikunja_bulk_update_tasks", { task_ids: [1], updates: { done: true } });
    expect(r.json.next.join(" ")).toContain("individually");
  });
});

describe("link_tasks", () => {
  it("creates, removes and validates relations", async () => {
    const { call, calls } = makeTools((c) => (c.path.startsWith("/tasks/") && c.path.includes("/relations") ? { json: {} } : undefined));
    const linked = await call("vikunja_link_tasks", { task_id: 1, other_task_id: 2, relation_kind: "subtask" });
    expect(linked.isError).toBe(false);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/tasks/1/relations", body: { relation_kind: "subtask", other_task_id: 2 } });
    expect(linked.json.next[0]).toContain('Task 2 is now "subtask" of task 1');

    const unlinked = await call("vikunja_link_tasks", { task_id: 1, other_task_id: 2, relation_kind: "subtask", action: "unlink" });
    expect(unlinked.isError).toBe(false);
    expect(calls[1]).toMatchObject({ method: "DELETE", path: "/tasks/1/relations/subtask/2" });

    const self = await call("vikunja_link_tasks", { task_id: 1, other_task_id: 1, relation_kind: "related" });
    expect(self.isError).toBe(true);
    await expect(call("vikunja_link_tasks", { task_id: 1, other_task_id: 2, relation_kind: "friends" })).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it("maps 409 to an already-exists hint", async () => {
    const { call } = makeTools(() => ({ status: 409, json: { message: "relation exists" } }));
    const r = await call("vikunja_link_tasks", { task_id: 1, other_task_id: 2, relation_kind: "blocking" });
    expect(r.json.next.join(" ")).toContain("already exists");
  });
});

describe("label management, comments, users", () => {
  it("does not duplicate an existing label and creates a new one otherwise", async () => {
    const { call, calls } = makeTools(taskRouter((c) => (c.path === "/labels" && c.method === "POST" ? { json: { id: 9, ...c.body, hex_color: c.body.hex_color } } : undefined)));
    const dup = await call("vikunja_manage_label", { action: "create", title: "bug" });
    expect(dup.json.already_existed).toBe(true);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    const created = await call("vikunja_manage_label", { action: "create", title: "Docs", color: "#00ff00" });
    expect(created.json).toMatchObject({ id: 9, title: "Docs", color: "#00ff00" });
    expect(calls.find((c) => c.method === "POST")!.body.hex_color).toBe("00ff00");
    expect((await call("vikunja_manage_label", { action: "delete" })).isError).toBe(true);
  });

  it("adds a comment and finds users", async () => {
    const { call } = makeTools((c) => {
      if (c.path === "/tasks/4/comments") return { json: { id: 1, comment: "hi", author: { id: 1, username: "ann" }, created: "2026-01-01T10:00:00Z" } };
      if (c.path === "/projects/2/projectusers") return { json: [{ id: 5, username: "bob", name: "Bob" }] };
      return undefined;
    });
    const c = await call("vikunja_add_comment", { task_id: 4, comment: "hi" });
    expect(c.json).toMatchObject({ task_id: 4, author: "ann", created: "2026-01-01T11:00:00+01:00" });
    const u = await call("vikunja_find_users", { project_id: 2, search: "b" });
    expect(u.json.users).toEqual([{ id: 5, username: "bob", name: "Bob" }]);
  });
});

describe("workspace metadata", () => {
  it("is cheap: a second call within the cache window makes no HTTP requests", async () => {
    const { call, calls } = makeTools((c) => {
      if (c.path === "/projects") return { json: envelope([{ id: 1, title: "Home", identifier: "HOME" }]) };
      if (c.path === "/labels") return { json: envelope(LABELS) };
      if (c.path === "/tasks") return { json: { items: [], total: 4, page: 1, per_page: 1, total_pages: 4 } };
      return undefined;
    });
    const first = await call("vikunja_workspace_metadata");
    expect(first.json.statistics).toMatchObject({ openTasks: 4, doneTasks: 4, overdueTasks: 4 });
    expect(first.json.quickLookup.projectIdByName).toEqual({ home: 1 });
    expect(first.json.quickLookup.labelIdByName).toEqual({ bug: 1, "feature request": 2 });
    expect(first.json.priorities).toHaveLength(6);
    expect(first.json.reference.relationKinds).toContain("blocking");
    const n = calls.length;
    await call("vikunja_workspace_metadata");
    expect(calls.length).toBe(n);
  });
});

describe("filter builder", () => {
  it("builds Vikunja filter expressions", () => {
    expect(buildFilterExpression({})).toBeNull();
    expect(
      buildFilterExpression(
        { done: false, priority_min: "high", due_date_to: "now+1w", start_date_from: "2026-01-01", percent_done_max: 50, assignees: ["ann", "bob"], raw_filter: "a = 1 || b = 2" },
        [4, 5],
      ),
    ).toBe("done = false && priority >= 3 && due_date <= now+1w && start_date >= '2026-01-01' && percent_done <= 0.5 && labels in 4, 5 && assignees in ann, bob && (a = 1 || b = 2)");
    expect(buildFilterExpression({ priority: 0 })).toBe("priority = 0");
  });

  it("passes sort, expand, timezone and pagination to the API", async () => {
    const { call, calls } = makeTools(taskRouter((c) => (c.path === "/projects/3/tasks" ? { json: { items: [apiTask()], total: 120, page: 2, per_page: 50, total_pages: 3 } } : undefined)));
    const r = await call("vikunja_list_tasks", {
      filters: { project_id: 3, search: "x", offset: 50, limit: 50 },
      sort_by: "due_date",
      order_by: "desc",
      expand: ["subtasks"],
    });
    const q = calls.find((c) => c.path === "/projects/3/tasks")!.query;
    expect(q.get("page")).toBe("2");
    expect(q.get("per_page")).toBe("50");
    expect(q.get("q")).toBe("x");
    expect(q.getAll("sort_by")).toEqual(["due_date"]);
    expect(q.getAll("order_by")).toEqual(["desc"]);
    expect(q.getAll("expand")).toEqual(["subtasks"]);
    expect(q.get("filter_timezone")).toBe("Europe/Warsaw");
    expect(r.json.next.join(" ")).toContain("filters.page=3");
    expect(r.json.tasks[0].url).toBe("http://vikunja.test/tasks/10");
  });

  it("suggests close names", () => {
    expect(closestNames("bugg", ["Bug", "Feature"])).toEqual(["Bug"]);
    expect(closestNames("zzzzzz", ["Bug", "Feature"])).toEqual([]);
  });
});
