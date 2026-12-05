/**
 * End-to-end smoke test over Streamable HTTP with the official MCP client:
 * lists tools and resources, reads the UI resource and calls every view tool.
 *   MCP_URL=http://127.0.0.1:3000/mcp MCP_AUTH_TOKEN=... npx tsx scripts/smoke.ts
 */
import { Client } from "@modelcontextprotocol/client";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/client";

const url = process.env.MCP_URL ?? "http://127.0.0.1:3000/mcp";
const token = process.env.MCP_AUTH_TOKEN;
const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(
  new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { Authorization: `Bearer ${token}` } } } : undefined),
);

const { tools } = await client.listTools();
console.log(`tools (${tools.length}):`, tools.map((t) => `${t.name}${(t._meta as { ui?: { visibility?: string[] } })?.ui?.visibility?.includes("app") && !(t._meta as { ui?: { visibility?: string[] } })?.ui?.visibility?.includes("model") ? " [app-only]" : ""}`).join(", "));
const { resources } = await client.listResources();
console.log("resources:", resources.map((r) => `${r.uri} (${r.mimeType})`).join(", "));
const res = await client.readResource({ uri: "ui://vikunja/app.html" });
const html = (res.contents[0] as { text?: string }).text ?? "";
console.log(`ui resource: ${html.length} chars, mime ${res.contents[0].mimeType}, meta ${JSON.stringify(res.contents[0]._meta)}`);

let failed = 0;
for (const [name, args] of [
  ["vikunja_show_dashboard", {}],
  ["vikunja_show_board", { sprint: "current" }],
  ["vikunja_show_timeline", { project: "Website relaunch" }],
  ["vikunja_show_sprint", {}],
  ["vikunja_show_tasks", { group_by: "label" }],
  ["vikunja_workspace_metadata", {}],
  ["vikunja_manage_sprint", { action: "list" }],
] as const) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0]?.text ?? "";
  const sc = r.structuredContent as { view?: string } | undefined;
  if (r.isError) failed++;
  console.log(`${r.isError ? "FAIL" : "ok  "} ${name} → ${sc?.view ? `view=${sc.view}, ` : ""}${text.split("\n")[0].slice(0, 110)}`);
}
await client.close();
process.exit(failed ? 1 : 0);
