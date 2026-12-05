/**
 * End-to-end: real server over HTTP, real Vikunja, views rendered in a sandboxed iframe by a
 * minimal AppBridge host, driven with Playwright. Every UI action is checked in Vikunja itself.
 *
 *   RUN_E2E=1 VIKUNJA_URL=... VIKUNJA_TOKEN=... npx vitest run tests/e2e
 * Needs `npm run build:ui` and `npx vite build -c tests/e2e/vite.host.config.ts` first,
 * and a Vikunja with the demo data (scripts/seed-demo.ts). It changes that data.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { type Browser, chromium, type FrameLocator, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VikunjaClient } from "../../src/server/vikunja/client.js";

const RUN = process.env.RUN_E2E === "1";
const PORT = 3998;
const SERVER = `http://127.0.0.1:${PORT}/mcp`;
const HOST_PORT = 3997;
// Served over http on loopback: Chrome blocks file:// pages from calling local servers.
const HOST = `http://127.0.0.1:${HOST_PORT}/`;
const SHOTS = resolve(process.env.E2E_SHOTS ?? "test-results/e2e");

let server: ChildProcess;
let hostServer: Server;
let browser: Browser;
const vk = new VikunjaClient(process.env.VIKUNJA_URL ?? "", process.env.VIKUNJA_TOKEN ?? "");

async function open(tool: string, args: Record<string, unknown> = {}, opts: { theme?: string; width?: number } = {}) {
  const page = await browser.newPage({ viewport: { width: (opts.width ?? 760) + 40, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const qs = new URLSearchParams({ server: SERVER, tool, args: JSON.stringify(args), theme: opts.theme ?? "light", width: String(opts.width ?? 760) });
  await page.goto(`${HOST}?${qs}`);
  await page.waitForFunction(() => window.__host?.ready || window.__host?.error, null, { timeout: 15000 });
  const hostError = await page.evaluate(() => window.__host.error);
  if (hostError) throw new Error(hostError);
  const frame = page.frameLocator("iframe");
  await frame.locator(".app-body").waitFor({ timeout: 10000 });
  return { page, frame, errors };
}

const toolCalls = (page: Page) => page.evaluate(() => window.__host.toolCalls.map((c) => c.name));
const shot = (page: Page, name: string) => page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });

async function waitForCall(page: Page, name: string) {
  await page.waitForFunction((n) => window.__host.toolCalls.some((c) => c.name === n), name, { timeout: 10000 });
}

async function drag(page: Page, frame: FrameLocator, source: string, target: string) {
  const a = await frame.locator(source).first().boundingBox();
  const b = await frame.locator(target).first().boundingBox();
  if (!a || !b) throw new Error(`Cannot drag ${source} → ${target}`);
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 10, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(b.height / 2, 60), { steps: 12 });
  await page.mouse.up();
}

describe.skipIf(!RUN)("MCP Apps views end to end", () => {
  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true });
    server = spawn("npx", ["tsx", "src/server/cli.ts", "--http"], {
      env: { ...process.env, PORT: String(PORT), CORS_ORIGINS: "*", MCP_AUTH_TOKEN: "", TIMEZONE: "Europe/Warsaw", LOG_LEVEL: "warn" },
      stdio: "inherit",
    });
    for (let i = 0; i < 50; i++) {
      try {
        if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) break;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    const hostHtml = readFileSync(resolve("tests/e2e/.host/index.html"));
    hostServer = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(hostHtml));
    await new Promise<void>((r) => hostServer.listen(HOST_PORT, "127.0.0.1", () => r()));
    browser = await chromium.launch();
  }, 30000);

  afterAll(async () => {
    await browser?.close();
    server?.kill();
    hostServer?.close();
  });

  it("renders every view without page errors", async () => {
    for (const [tool, args] of [
      ["vikunja_show_dashboard", {}],
      ["vikunja_show_board", { sprint: "current" }],
      ["vikunja_show_timeline", { project: "Website relaunch" }],
      ["vikunja_show_sprint", {}],
      ["vikunja_show_tasks", { group_by: "project" }],
    ] as const) {
      for (const theme of ["light", "dark"]) {
        const { page, errors } = await open(tool, args, { theme });
        await shot(page, `${tool.replace("vikunja_show_", "")}-${theme}`);
        expect(errors, `${tool} ${theme}`).toEqual([]);
        await page.close();
      }
    }
  }, 120000);

  it("board: dragging a card to another column moves the task in Vikunja", async () => {
    const { page, frame } = await open("vikunja_show_board", { sprint: "current" });
    const title = (await frame.locator(".col").first().locator(".card .card-title").first().textContent())!;
    const target = frame.locator(".col").nth(1);
    const targetTitle = (await target.locator(".col-title").textContent())!;
    await drag(page, frame, `.col:nth-child(1) .card`, `.col:nth-child(2) .col-list`);
    await waitForCall(page, "vikunja_ui_move_task");
    await expect.poll(async () => (await target.locator(".card-title").allTextContents()).includes(title)).toBe(true);

    const call = await page.evaluate(() => window.__host.toolCalls.find((c) => c.name === "vikunja_ui_move_task")!.arguments as { task_id: number; project_id: number; view_id: number; bucket_id: number });
    const buckets = await vk.getBucketsWithTasks(call.project_id, call.view_id);
    const bucket = buckets.find((b) => (b.tasks ?? []).some((t) => t.id === call.task_id));
    expect(bucket?.title).toBe(targetTitle);
    await shot(page, "board-after-drag");
    await page.close();
  }, 60000);

  it("list: ticking a task marks it done in Vikunja, Undo reopens it", async () => {
    const { page, frame } = await open("vikunja_show_tasks", { group_by: "project" });
    const row = frame.locator(".row").first();
    const title = (await row.locator(".row-title").textContent())!;
    const id = Number((await row.locator(".ident").textContent())!.replace("#", ""));
    await row.locator(".donebox").click();
    await waitForCall(page, "vikunja_update_task");
    await shot(page, "list-after-done");
    // The view must not resize itself in a loop (each resize is a host round-trip).
    expect((await page.evaluate(() => window.__host.sizes.length))).toBeLessThan(6);
    await expect.poll(async () => (await vk.getTask(id)).done).toBe(true);
    await frame.getByRole("button", { name: "Undo" }).click();
    await expect.poll(async () => (await vk.getTask(id)).done).toBe(false);
    expect(title.length).toBeGreaterThan(0);
    await page.close();
  }, 60000);

  it("timeline: moving a bar with the keyboard shifts its dates by one day", async () => {
    const { page, frame } = await open("vikunja_show_timeline", { project: "Website relaunch" });
    const bar = frame.locator(".bar:not(.is-done)").first();
    const label = (await bar.getAttribute("aria-label"))!;
    const name = label.split(":")[0];
    const tasks = await vk.getAllTasks({ filter: `title like "${name}"` });
    const before = tasks.find((t) => t.title === name)!;
    await bar.focus();
    await page.keyboard.press("ArrowRight");
    await waitForCall(page, "vikunja_update_task");
    await expect
      .poll(async () => {
        const after = await vk.getTask(before.id);
        return Math.round((Date.parse(after.start_date!) - Date.parse(before.start_date!)) / 864e5);
      })
      .toBe(1);
    await page.close();
  }, 60000);

  it("timeline: the chart fills the width, scrolls sideways and grows at both edges", async () => {
    const { page, frame } = await open("vikunja_show_timeline", { project: "Website relaunch" });
    await frame.locator('button:has-text("Months")').click();
    const gantt = frame.locator(".gantt");
    const size = () => gantt.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sl: el.scrollLeft }));
    const first = await size();
    expect(first.sw).toBeGreaterThan(first.cw);
    await gantt.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect.poll(async () => (await size()).sw).toBeGreaterThan(first.sw);
    const grown = await size();
    await gantt.evaluate((el) => el.scrollTo({ left: 0 }));
    // Days are prepended on the left and the view keeps its place, so it is not stuck at 0.
    await expect.poll(async () => (await size()).sl).toBeGreaterThan(0);
    expect((await size()).sw).toBeGreaterThan(grown.sw);
    await shot(page, "timeline-scrolled");
    await page.close();
  }, 60000);

  it("sprint planner: the backlog can be limited to one project", async () => {
    const { page, frame } = await open("vikunja_show_sprint", {});
    const select = frame.locator(".backlog-scope select");
    await expect.poll(() => select.count()).toBe(1);
    const option = select.locator("option").filter({ hasNotText: /^(All projects|Projects in this sprint)/ }).first();
    const [value, label] = [await option.getAttribute("value"), (await option.textContent())!];
    await select.selectOption(value!);
    const expected = Number(label.match(/\((\d+)\)$/)![1]);
    await expect.poll(() => frame.locator(".backlog .card").count()).toBe(expected);
    await shot(page, "sprint-backlog-scope");
    await page.close();
  }, 60000);

  it("sprint planner: dragging from the backlog adds the task to the sprint", async () => {
    const { page, frame } = await open("vikunja_show_sprint", {});
    const card = frame.locator(".backlog .card").first();
    const id = Number((await card.locator(".ident").textContent())!.replace("#", ""));
    await drag(page, frame, ".backlog .card", ".cols .col:nth-child(1) .col-list");
    await shot(page, "sprint-after-drag");
    await waitForCall(page, "vikunja_manage_sprint");
    const sprintId = await page.evaluate(() => (window.__host.toolCalls.find((c) => c.name === "vikunja_manage_sprint")!.arguments as { sprint: number }).sprint);
    await expect.poll(async () => (await vk.getTaskLabelIds(id)).includes(sprintId)).toBe(true);
    await page.close();
  }, 60000);

  it("app tools: the model can highlight and open tasks in the open view (WebMCP bridge)", async () => {
    const { page, frame } = await open("vikunja_show_board", { sprint: "current" });
    const names = await page.evaluate(async () => (await window.__host.bridge!.listTools({})).tools.map((t) => t.name));
    expect(names).toEqual(expect.arrayContaining(["view_filter", "view_highlight_tasks", "view_open_task", "view_get_state", "view_refresh"]));
    const id = Number((await frame.locator(".card .ident").first().textContent())!.replace("#", ""));
    const res = await page.evaluate(async (taskId) => window.__host.bridge!.callTool({ name: "view_highlight_tasks", arguments: { task_ids: [taskId] } }), id);
    expect(JSON.stringify(res)).toContain("Highlighted 1");
    await expect.poll(() => frame.locator(".card.is-highlight").count()).toBe(1);
    await page.evaluate(async (taskId) => window.__host.bridge!.callTool({ name: "view_open_task", arguments: { task_id: taskId } }), id);
    await frame.locator(".detail").waitFor();
    const state = await page.evaluate(async () => window.__host.bridge!.callTool({ name: "view_get_state", arguments: {} }));
    expect(JSON.stringify(state)).toContain(`#${id}`);
    await page.close();
  }, 60000);

  it("detail panel: Discuss in chat sends a message and selection updates model context", async () => {
    const { page, frame } = await open("vikunja_show_board", { sprint: "current" });
    await frame.locator(".card").first().click();
    await frame.getByRole("button", { name: "Discuss in chat" }).click();
    await page.waitForFunction(() => window.__host.messages.length > 0);
    const ctx = await page.evaluate(() => window.__host.context.length);
    expect(ctx).toBeGreaterThan(0);
    await shot(page, "board-detail");
    await page.close();
  }, 60000);

  it("records which server tools the views used", async () => {
    const { page } = await open("vikunja_show_dashboard");
    expect(await toolCalls(page)).toEqual([]);
    await page.close();
  });
});
