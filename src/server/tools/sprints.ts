/**
 * vikunja_manage_sprint: sprints (Scrum iterations / Linear-style cycles) stored as Vikunja labels.
 * See domain/sprints.ts for the storage convention.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { SprintInfo } from "../../shared/views.js";
import type { ToolContext } from "../context.js";
import { addDays, dayIn, isDay, parseDays } from "../domain/dates.js";
import { formatSprintDescription, listSprints, nextSprintName, resolveSprint } from "../domain/sprints.js";
import { fail, failFrom, ok } from "./respond.js";

const SPRINT_COLORS = ["2563eb", "0d9488", "c2410c", "7c3aed", "be123c", "4d7c0f"];

const ref = z.union([z.number().int(), z.string().min(1)]);

export function registerSprintTools(server: McpServer, ctx: ToolContext) {
  server.registerTool(
    "vikunja_manage_sprint",
    {
      title: "Manage sprints",
      description: `Plan work in sprints (time-boxed iterations, like Scrum sprints or Linear cycles). Vikunja has no native sprints; each sprint is a label with dates and a goal, so it works across projects and shows up in Vikunja too.
Actions:
- list: all sprints with state (planned / active / closed) and task counts.
- create: name (default "Sprint N+1"), start (default: day after the last sprint ends, or today), end or length (default "2w"), goal.
- update: change name, dates or goal of a sprint.
- add_tasks / remove_tasks: put tasks into or take them out of a sprint (task_ids). A task is in at most one open sprint; adding moves it from any other open sprint.
- close: mark the sprint closed. Unfinished tasks go to carry_over: "next" (next planned sprint, created if missing), a sprint id/name, or "backlog" (default).
Refer to a sprint by id, name, or "current" / "next" / "previous". Show it with vikunja_show_sprint.`,
      inputSchema: z.object({
        action: z.enum(["list", "create", "update", "add_tasks", "remove_tasks", "close"]),
        sprint: ref.optional().describe('Sprint id, name, or "current" / "next" / "previous". Default "current".'),
        name: z.string().optional(),
        start: z.string().optional().describe("YYYY-MM-DD"),
        end: z.string().optional().describe("YYYY-MM-DD, last day of the sprint"),
        length: z.union([z.string(), z.number()]).optional().describe('Instead of end: "2w", "10d" or days.'),
        goal: z.string().max(500).optional(),
        task_ids: z.array(z.number().int()).optional(),
        carry_over: ref.optional().describe('For close: "backlog" (default), "next", or a sprint id/name.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (args) => {
      const tz = ctx.config.timezone;
      try {
        const labels = await ctx.client.getLabels(false);
        const sprints = listSprints(labels, tz);
        const find = (r: number | string | undefined) => resolveSprint(sprints, r, tz);
        const missing = () =>
          fail(
            sprints.length ? `No sprint matches "${args.sprint ?? "current"}".` : "There are no sprints yet.",
            sprints.length
              ? [`Known sprints: ${sprints.map((s) => `${s.name} (id ${s.id}, ${s.state})`).join(", ")}`]
              : ['Create one: action="create" (defaults: next sprint name, today, 2 weeks).'],
          );

        switch (args.action) {
          case "list": {
            const counts = await Promise.all(
              sprints.map(async (s) => {
                const [total, open] = await Promise.all([
                  ctx.client.countTasks(`labels in ${s.id}`, tz),
                  ctx.client.countTasks(`labels in ${s.id} && done = false`, tz),
                ]);
                return { ...s, tasks: total, open };
              }),
            );
            return ok({ today: dayIn(tz), sprints: counts }, sprints.length ? ["vikunja_show_sprint to open the planner."] : ['action="create" to start the first sprint.']);
          }

          case "create": {
            const today = dayIn(tz);
            const last = [...sprints].sort((a, b) => b.end.localeCompare(a.end))[0];
            const start = args.start ?? (last && last.end >= today ? addDays(last.end, 1) : today);
            if (!isDay(start)) return fail(`start must be YYYY-MM-DD, got "${start}".`);
            let end = args.end;
            if (!end) {
              const days = parseDays(args.length ?? "2w");
              if (!days) return fail(`length must look like "2w" or "10d", got "${args.length}".`);
              end = addDays(start, days - 1);
            }
            if (!isDay(end) || end < start) return fail(`end must be YYYY-MM-DD on or after ${start}.`);
            const name = args.name?.trim() || nextSprintName(sprints);
            if (labels.some((l) => l.title.toLowerCase() === name.toLowerCase())) {
              return fail(`A label named "${name}" already exists.`, ["Pick another name."]);
            }
            const created = await ctx.client.createLabel({
              title: name,
              description: formatSprintDescription({ start, end, goal: args.goal }),
              color: SPRINT_COLORS[sprints.length % SPRINT_COLORS.length],
            });
            let added = 0;
            if (args.task_ids?.length) added = await moveIntoSprint(ctx, created.id, args.task_ids, sprints);
            return ok(
              { created: { id: created.id, name, start, end, goal: args.goal ?? "" }, tasks_added: added },
              ["add_tasks to fill it, or vikunja_show_sprint to plan it visually with the backlog."],
            );
          }

          case "update": {
            const s = find(args.sprint);
            if (!s) return missing();
            let end = args.end ?? s.end;
            const start = args.start ?? s.start;
            if (args.length && !args.end) {
              const days = parseDays(args.length);
              if (days) end = addDays(start, days - 1);
            }
            if (!isDay(start) || !isDay(end) || end < start) return fail("Dates must be YYYY-MM-DD with end on or after start.");
            await ctx.client.updateLabel(s.id, {
              ...(args.name ? { title: args.name } : {}),
              description: formatSprintDescription({ start, end, state: s.state, goal: args.goal ?? s.goal }),
            });
            return ok({ updated: { id: s.id, name: args.name ?? s.name, start, end, goal: args.goal ?? s.goal } });
          }

          case "add_tasks": {
            const s = find(args.sprint);
            if (!s) return missing();
            if (!args.task_ids?.length) return fail("task_ids is required.", ["Find tasks with vikunja_list_tasks."]);
            const moved = await moveIntoSprint(ctx, s.id, args.task_ids, sprints);
            return ok({ sprint: s.name, added: moved }, ["vikunja_show_sprint to see the sprint board."]);
          }

          case "remove_tasks": {
            const s = find(args.sprint);
            if (!s) return missing();
            if (!args.task_ids?.length) return fail("task_ids is required.");
            await Promise.all(args.task_ids.map((id) => ctx.client.removeTaskLabel(id, s.id)));
            return ok({ sprint: s.name, removed: args.task_ids.length });
          }

          case "close": {
            const s = find(args.sprint);
            if (!s) return missing();
            const open = await ctx.client.getAllTasks({ filter: `labels in ${s.id} && done = false`, filter_timezone: tz });
            const carry = args.carry_over ?? "backlog";
            let target: SprintInfo | undefined;
            let createdNext = false;
            if (carry !== "backlog" && open.length) {
              target = carry === "next" ? sprints.find((x) => x.state === "planned" && x.id !== s.id) : find(carry);
              if (!target && carry === "next") {
                const start = addDays(s.end, 1);
                const name = nextSprintName(sprints);
                const lbl = await ctx.client.createLabel({
                  title: name,
                  description: formatSprintDescription({ start, end: addDays(start, 13) }),
                  color: SPRINT_COLORS[sprints.length % SPRINT_COLORS.length],
                });
                target = { id: lbl.id, name, start, end: addDays(start, 13), goal: "", state: "planned", color: null };
                createdNext = true;
              }
              if (!target) return fail(`carry_over "${carry}" does not match a sprint.`);
            }
            for (const t of open) {
              await ctx.client.removeTaskLabel(t.id, s.id);
              if (target) await ctx.client.addTaskLabel(t.id, target.id);
            }
            await ctx.client.updateLabel(s.id, { description: formatSprintDescription({ start: s.start, end: s.end, state: "closed", goal: s.goal }) });
            return ok(
              {
                closed: s.name,
                unfinished: open.length,
                carried_to: target ? target.name : "backlog",
                ...(createdNext ? { created_next_sprint: target!.name } : {}),
              },
              ["vikunja_show_sprint sprint=next to plan the next one."],
            );
          }
        }
      } catch (err) {
        return failFrom(err, `Sprint ${args.action} failed`);
      }
    },
  );
}

/** Adds the sprint label and removes any other open sprint label. Returns the number of tasks handled. */
async function moveIntoSprint(ctx: ToolContext, sprintId: number, taskIds: number[], sprints: SprintInfo[]): Promise<number> {
  const others = sprints.filter((s) => s.id !== sprintId && s.state !== "closed").map((s) => s.id);
  for (const id of taskIds) {
    const current = await ctx.client.getTaskLabelIds(id);
    const target = current.filter((l) => !others.includes(l));
    if (!target.includes(sprintId)) target.push(sprintId);
    await ctx.client.setTaskLabels(id, target);
  }
  return taskIds.length;
}
