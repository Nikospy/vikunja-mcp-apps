/**
 * Renders the built UI (dist/ui/app.html) with the fixtures in src/ui/dev/fixtures in headless
 * Chromium and saves screenshots, without an MCP host (preview mode).
 *   npx tsx scripts/screenshots.ts [outDir] [view,view] [widths]
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const out = resolve(process.argv[2] ?? "docs/screenshots");
const onlyList = (process.argv[3] ?? "").split(",").filter(Boolean);
const only = onlyList.length ? onlyList : undefined;
const widths = (process.argv[4] ?? "760,1440").split(",").map(Number);
const themes = (process.env.THEMES ?? "light,dark").split(",") as ("light" | "dark")[];
mkdirSync(out, { recursive: true });

const html = readFileSync("dist/ui/app.html", "utf8");
const fixtures = readdirSync("src/ui/dev/fixtures").filter((f) => f.endsWith(".json") && (!only || only.includes(f.replace(/\.json$/, ""))));

const browser = await chromium.launch();
const errors: string[] = [];
for (const file of fixtures) {
  const name = file.replace(/\.json$/, "");
  const view = JSON.parse(readFileSync(join("src/ui/dev/fixtures", file), "utf8"));
  for (const theme of themes) {
    for (const width of widths) {
      const preview = `<script>window.__VIKUNJA_PREVIEW__=${JSON.stringify({ view, theme, locale: "en-US" })}</script>`;
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme, deviceScaleFactor: 1 });
      page.on("pageerror", (e) => errors.push(`${name}/${theme}/${width}: ${e.message}`));
      page.on("console", (m) => m.type() === "error" && errors.push(`${name}/${theme}/${width}: ${m.text()}`));
      const tmp = join(out, `.tmp-${name}.html`);
      writeFileSync(tmp, html.replace("<head>", `<head>${preview}`));
      await page.goto(`file://${tmp}`);
      await page.waitForSelector(".app-body", { timeout: 5000 }).catch(() => errors.push(`${name}/${theme}/${width}: did not render`));
      await page.waitForTimeout(150);
      // Crop to the rendered content (what a host would size the iframe to), capped for long lists.
      const height = Math.min(await page.evaluate(() => Math.ceil(document.getElementById("root")!.getBoundingClientRect().bottom)), 1400);
      await page.screenshot({ path: join(out, `${name}-${theme}-${width}.png`), fullPage: true, clip: { x: 0, y: 0, width, height } });
      await page.close();
    }
  }
}
await browser.close();
for (const f of readdirSync(out)) if (f.startsWith(".tmp-")) await import("node:fs").then((fs) => fs.rmSync(join(out, f)));
console.log(errors.length ? `Errors:\n${errors.join("\n")}` : "No page errors.");
