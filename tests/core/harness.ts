/**
 * Test harness: a fake Vikunja (fetchImpl) and a minimal McpServer stand-in that captures
 * registered tools so handlers can be called directly, with input parsed by their zod schemas.
 */
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import type { Config } from "../../src/server/config.js";
import { VikunjaClient } from "../../src/server/vikunja/client.js";
import { registerCoreTools } from "../../src/server/tools/core/index.js";

export interface FakeCall {
  method: string;
  path: string; // path after /api/v1|v2, without query
  query: URLSearchParams;
  body: any;
  headers: Record<string, string>;
}

export type Reply = { status?: number; json?: unknown } | undefined;
export type Router = (call: FakeCall) => Reply | Promise<Reply>;

export function envelope<T>(items: T[]) {
  return { items, total: items.length, page: 1, per_page: 50, total_pages: 1 };
}

export function makeFetch(router: Router) {
  const calls: FakeCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const call: FakeCall = {
      method: init?.method ?? "GET",
      path: url.pathname.replace(/^\/api\/v[12]/, ""),
      query: url.searchParams,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      headers: (init?.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const reply = (await router(call)) ?? { status: 404, json: { message: `no fake route for ${call.method} ${call.path}` } };
    const status = reply.status ?? 200;
    const text = reply.json === undefined ? "" : JSON.stringify(reply.json);
    return new Response(text, { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export const testConfig = (over: Partial<Config> = {}): Config => ({
  vikunjaUrl: "http://vikunja.test",
  vikunjaToken: "tok",
  authToken: "",
  port: 0,
  host: "127.0.0.1",
  allowedHosts: [],
  timezone: "Europe/Warsaw",
  publicUrl: "",
  logLevel: "error",
  ...over,
});

type Handler = (args: any, ctx: unknown) => CallToolResult | Promise<CallToolResult>;
export interface CapturedTool {
  config: { title?: string; description?: string; inputSchema: z.ZodType; annotations?: Record<string, unknown> };
  cb: Handler;
}

export function makeTools(router: Router, config: Config = testConfig()) {
  const { fetchImpl, calls } = makeFetch(router);
  const client = new VikunjaClient(config.vikunjaUrl, config.vikunjaToken, { fetchImpl, retries: 0 });
  return { ...captureTools(client, config), calls, client };
}

/** Registers the core tools against any client (fake or real) and returns a `call` helper. */
export function captureTools(client: VikunjaClient, config: Config) {
  const tools = new Map<string, CapturedTool>();
  const fakeServer = {
    registerTool(name: string, config: CapturedTool["config"], cb: Handler) {
      tools.set(name, { config, cb });
      return {};
    },
  } as unknown as McpServer;
  registerCoreTools(fakeServer, { client, config });

  /** Calls a tool the way the SDK would: parse the input with the tool's schema, then run the handler. */
  async function call(name: string, args: Record<string, unknown> = {}) {
    const tool = tools.get(name);
    if (!tool) throw new Error(`tool not registered: ${name}`);
    const parsed = tool.config.inputSchema.parse(args);
    const result = await tool.cb(parsed, {});
    const text = (result.content[0] as { text: string }).text;
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { result, text, json, isError: result.isError === true };
  }
  return { call, tools };
}

export const INFO = { version: "v2.8.0", frontend_url: "http://vikunja.test/" };

/** A task as the v2 API returns it, with overrides. */
export function apiTask(over: Record<string, unknown> = {}) {
  return {
    id: 10,
    title: "T",
    project_id: 1,
    done: false,
    priority: 0,
    percent_done: 0,
    due_date: "0001-01-01T00:00:00Z",
    labels: null,
    assignees: null,
    ...over,
  };
}
