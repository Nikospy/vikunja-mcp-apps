/**
 * Writes the structuredContent of every view to src/ui/dev/fixtures/ for UI development.
 *   VIKUNJA_URL=... VIKUNJA_TOKEN=... npx tsx scripts/dump-views.ts
 * Point it at a demo instance (see seed-demo.ts): fixtures are committed.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { buildBoard, buildDashboard, buildList, buildSprint, buildTimeline } from "../src/server/apps/builders.js";
import { loadConfig } from "../src/server/config.js";
import { VikunjaClient } from "../src/server/vikunja/client.js";

const config = loadConfig({ ...process.env, TIMEZONE: process.env.TIMEZONE || "Europe/Warsaw" });
const ctx = { config, client: new VikunjaClient(config.vikunjaUrl, config.vikunjaToken) };
const out = new URL("../src/ui/dev/fixtures/", import.meta.url);
mkdirSync(out, { recursive: true });

const jobs = {
  dashboard: () => buildDashboard(ctx),
  board: () => buildBoard(ctx, { sprint: "current" }),
  "board-project": () => buildBoard(ctx, { project: "Mobile app" }),
  timeline: () => buildTimeline(ctx, { project: "Website relaunch" }),
  sprint: () => buildSprint(ctx, {}),
  list: () => buildList(ctx, { group_by: "priority" }),
};

for (const [name, job] of Object.entries(jobs)) {
  const { view, summary } = await job();
  writeFileSync(new URL(`${name}.json`, out), JSON.stringify(view, null, 2));
  console.log(`--- ${name}\n${summary.slice(0, 600)}\n`);
}
