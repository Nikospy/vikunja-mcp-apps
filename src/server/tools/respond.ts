/**
 * Tool results. Every result, success or error, tells the model what it can do next:
 * a short `next` list of concrete follow-ups beats a model guessing the next call.
 */
import type { CallToolResult } from "@modelcontextprotocol/server";
import { VikunjaError } from "../vikunja/client.js";

export function ok(data: unknown, next: string[] = [], structuredContent?: Record<string, unknown>): CallToolResult {
  const payload = next.length ? { ...(asObject(data)), next } : data;
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

/** Plain-text success, for summaries written for the model rather than raw data. */
export function text(message: string, structuredContent?: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: message }],
    ...(structuredContent ? { structuredContent } : {}),
  };
}

export function fail(message: string, next: string[] = [], code?: string): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: message, ...(code ? { code } : {}), next }, null, 2) }],
  };
}

/** Maps any thrown error to a model-readable result with recovery hints. */
export function failFrom(err: unknown, context: string, next: string[] = []): CallToolResult {
  if (err instanceof VikunjaError) {
    const hints = [...next];
    if (err.status === 401) hints.push("The Vikunja token was rejected or lacks permission for this endpoint. Check VIKUNJA_TOKEN scopes.");
    if (err.status === 403) hints.push("The token has no access to this project or task.");
    if (err.status === 404) hints.push("It does not exist (or is not visible to this token). Look it up again with vikunja_list_tasks or vikunja_list_projects.");
    if (err.status === undefined) hints.push("Vikunja is unreachable. Check VIKUNJA_URL and that the server is running.");
    return fail(`${context}: ${err.message}`, hints, err.status ? `http_${err.status}` : "unreachable");
  }
  return fail(`${context}: ${(err as Error)?.message ?? String(err)}`, next);
}

function asObject(data: unknown): Record<string, unknown> {
  if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
  return { result: data };
}
