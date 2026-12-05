/**
 * Fills a Vikunja instance with demo data for screenshots and manual testing:
 * projects, a phased plan with dependencies, sprints, labels, priorities and dates.
 *
 *   VIKUNJA_URL=http://localhost:3456 VIKUNJA_TOKEN=... npm run seed:demo
 *
 * Use a throwaway instance or account: it creates real projects. Re-running adds a second copy.
 */
import { addDays, dayIn, startOfDay } from "../src/server/domain/dates.js";
import { formatSprintDescription } from "../src/server/domain/sprints.js";
import { VikunjaClient } from "../src/server/vikunja/client.js";

const url = process.env.VIKUNJA_URL;
const token = process.env.VIKUNJA_TOKEN;
const tz = process.env.TIMEZONE || "Europe/Warsaw";
if (!url || !token) {
  console.error("Set VIKUNJA_URL and VIKUNJA_TOKEN.");
  process.exit(1);
}
const client = new VikunjaClient(url.replace(/\/+$/, ""), token);
const today = dayIn(tz);
const at = (offset: number, hour = 9) => new Date(startOfDay(addDays(today, offset), tz).getTime() + hour * 3600_000).toISOString();

async function main() {
  // ---- labels
  const labelSpecs = [
    ["design", "be185d"],
    ["frontend", "2563eb"],
    ["backend", "0d9488"],
    ["bug", "dc2626"],
    ["research", "7c3aed"],
    ["content", "ca8a04"],
  ] as const;
  const labels: Record<string, number> = {};
  for (const [title, color] of labelSpecs) labels[title] = (await client.createLabel({ title, color })).id;

  // ---- sprints: previous (closed), current (active), next (planned)
  const s1Start = addDays(today, -19);
  const s2Start = addDays(today, -5);
  const s3Start = addDays(today, 9);
  const sprint = async (title: string, start: string, goal: string, color: string, closed = false) =>
    (
      await client.createLabel({
        title,
        color,
        description: formatSprintDescription({ start, end: addDays(start, 13), goal, state: closed ? "closed" : undefined }),
      })
    ).id;
  const s1 = await sprint("Sprint 11", s1Start, "Checkout redesign shipped to beta", "64748b", true);
  const s2 = await sprint("Sprint 12", s2Start, "Onboarding flow live for all new users", "2563eb");
  const s3 = await sprint("Sprint 13", s3Start, "Offline mode and sync conflicts", "0d9488");

  // ---- projects
  const website = await client.createProject({ title: "Website relaunch", color: "#0d9488", description: "New marketing site, phased plan." });
  const app = await client.createProject({ title: "Mobile app", color: "#2563eb", description: "iOS and Android app, run in sprints." });
  const marketing = await client.createProject({ title: "Marketing", color: "#ca8a04" });
  const ops = await client.createProject({ title: "Operations", color: "#7c3aed" });

  type Spec = {
    title: string;
    start?: number;
    end?: number;
    due?: number;
    priority?: number;
    percent?: number;
    done?: boolean;
    labels?: string[];
    sprint?: number;
    description?: string;
  };
  const make = async (projectId: number, s: Spec) => {
    const task = await client.createTask(projectId, {
      title: s.title,
      description: s.description,
      start_date: s.start !== undefined ? at(s.start) : undefined,
      end_date: s.end !== undefined ? at(s.end, 17) : undefined,
      due_date: s.due !== undefined ? at(s.due, 17) : undefined,
      priority: s.priority,
      percent_done: s.percent,
      label_ids: [...(s.labels ?? []).map((l) => labels[l]), ...(s.sprint ? [s.sprint] : [])],
    });
    if (s.done) await client.updateTask(task.id, { done: true });
    else if (s.percent) await moveToDoing(projectId, task.id);
    return task.id;
  };
  // Started work goes to the kanban column "Doing" (Vikunja creates To-Do / Doing / Done).
  async function moveToDoing(projectId: number, taskId: number) {
    const view = await client.getKanbanView(projectId);
    if (!view) return;
    const doing = (await client.getBuckets(projectId, view.id)).find((b) => /doing|in progress/i.test(b.title));
    if (doing) await client.moveTaskToBucket(projectId, view.id, doing.id, taskId);
  }

  // Website: waterfall phases with dependencies
  const w = {
    discovery: await make(website.id, { title: "Discovery interviews", start: -24, end: -15, done: true, labels: ["research"], percent: 100 }),
    ia: await make(website.id, { title: "Information architecture", start: -14, end: -6, done: true, labels: ["design"], percent: 100 }),
    wire: await make(website.id, { title: "Wireframes for key pages", start: -6, end: 3, percent: 70, labels: ["design"], priority: 3 }),
    visual: await make(website.id, { title: "Visual design system", start: 2, end: 14, labels: ["design"], priority: 3 }),
    copy: await make(website.id, { title: "Write page copy", start: 0, end: 12, percent: 20, labels: ["content"] }),
    build: await make(website.id, { title: "Build pages in CMS", start: 13, end: 30, labels: ["frontend"], priority: 2 }),
    seo: await make(website.id, { title: "SEO redirects map", start: 22, end: 28, labels: ["backend"] }),
    qa: await make(website.id, { title: "QA and accessibility audit", start: 29, end: 35, labels: ["frontend"], priority: 4 }),
    launch: await make(website.id, { title: "Launch", due: 36, priority: 5 }),
  };
  const precedes: [number, number][] = [
    [w.discovery, w.ia],
    [w.ia, w.wire],
    [w.wire, w.visual],
    [w.visual, w.build],
    [w.copy, w.build],
    [w.build, w.qa],
    [w.seo, w.launch],
    [w.qa, w.launch],
  ];
  for (const [a, b] of precedes) await client.createRelation(a, "precedes", b);

  // Mobile app: sprint work
  const appTasks: Spec[] = [
    { title: "Welcome screens", sprint: s1, done: true, labels: ["design"] },
    { title: "Fix crash on Android 13 camera", sprint: s1, done: true, labels: ["bug"], priority: 4 },
    { title: "Sign up with email and magic link", sprint: s2, done: true, labels: ["backend"], priority: 3 },
    { title: "Onboarding checklist component", sprint: s2, percent: 60, labels: ["frontend"], priority: 3, due: 2 },
    { title: "Push notification permission prompt", sprint: s2, labels: ["frontend"], priority: 2, due: 4 },
    { title: "Analytics events for onboarding funnel", sprint: s2, labels: ["backend"], priority: 2, due: 6 },
    { title: "Empty states for first run", sprint: s2, percent: 30, labels: ["design"], due: 3 },
    { title: "Fix keyboard covering input on iOS", sprint: s2, labels: ["bug"], priority: 4, due: -1 },
    { title: "Offline queue for writes", sprint: s3, labels: ["backend"], priority: 3 },
    { title: "Conflict resolution UI", sprint: s3, labels: ["design", "frontend"] },
    { title: "Dark mode polish", labels: ["design"], priority: 1 },
    { title: "Tablet layout", labels: ["frontend"], priority: 2 },
    { title: "Crash reporting dashboard", labels: ["backend"], priority: 2 },
    { title: "Localize to German and Polish", labels: ["content"], priority: 1 },
  ];
  for (const s of appTasks) await make(app.id, s);
  // Put sprint 11's done tasks in the past for the burndown.
  // (done_at is set by Vikunja to now; the burndown uses it as is.)

  const marketingTasks: Spec[] = [
    { title: "Launch announcement post", due: 36, labels: ["content"], priority: 3 },
    { title: "Newsletter: December issue", due: 1, labels: ["content"], priority: 2, percent: 50 },
    { title: "Customer story with Acme", due: 10, labels: ["content"] },
    { title: "Refresh pricing page screenshots", due: -2, labels: ["design"], priority: 2 },
  ];
  for (const s of marketingTasks) await make(marketing.id, s);

  const opsTasks: Spec[] = [
    { title: "Renew TLS certificates", due: 0, priority: 4 },
    { title: "Quarterly backup restore test", due: 5, priority: 3 },
    { title: "Rotate API keys", due: -3, priority: 3 },
    { title: "Update on-call rotation", due: 12 },
  ];
  for (const s of opsTasks) await make(ops.id, s);

  console.log(
    JSON.stringify({ projects: { website: website.id, app: app.id, marketing: marketing.id, ops: ops.id }, sprints: { s1, s2, s3 }, labels }, null, 2),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
