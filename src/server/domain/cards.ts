/** Turns Vikunja tasks into the compact cards the views render. */
import type { TaskCard } from "../../shared/views.js";
import { dateOrNull } from "../vikunja/mappers.js";
import type { VProject, VTask } from "../vikunja/types.js";

export interface CardContext {
  vikunjaUrl: string;
  projects: Map<number, VProject>;
  /** Label id → true for labels that are sprints. */
  sprintLabelIds: Set<number>;
}

function color(hex: string | undefined | null): string | null {
  if (!hex) return null;
  const clean = hex.replace(/^#/, "");
  return /^[0-9a-f]{6}$/i.test(clean) ? `#${clean.toLowerCase()}` : null;
}

export function toCard(task: VTask, ctx: CardContext): TaskCard {
  const project = ctx.projects.get(task.project_id);
  const labels = (task.labels ?? []).map((l) => ({ id: l.id, title: l.title, color: color(l.hex_color) }));
  const sprint = labels.find((l) => ctx.sprintLabelIds.has(l.id));
  const related = task.related_tasks ?? {};
  const waitsFor = [...(related.blocked ?? []), ...(related.follows ?? [])].map((t) => t.id);
  return {
    id: task.id,
    title: task.title,
    // The global id, not the per-project index: it is what the tools and the chat use.
    identifier: `#${task.id}`,
    projectId: task.project_id,
    projectTitle: project?.title ?? `Project ${task.project_id}`,
    projectColor: color(project?.hex_color),
    done: task.done,
    doneAt: task.done ? dateOrNull(task.done_at) : null,
    priority: task.priority ?? 0,
    due: dateOrNull(task.due_date),
    start: dateOrNull(task.start_date),
    end: dateOrNull(task.end_date),
    percent: Math.round((task.percent_done ?? 0) * 100),
    // Sprint labels are shown as the sprint, not as a label chip.
    labels: labels.filter((l) => !ctx.sprintLabelIds.has(l.id)),
    assignees: (task.assignees ?? []).map((u) => ({ id: u.id, name: u.name || u.username })),
    color: color(task.hex_color),
    sprintId: sprint?.id ?? null,
    bucketId: task.bucket_id || null,
    position: task.position ?? null,
    waitsFor: [...new Set(waitsFor)],
    repeats: (task.repeat_after ?? 0) > 0 || task.repeat_mode === 1,
    hasDescription: Boolean(task.description && task.description.trim() && task.description.trim() !== "<p></p>"),
    url: `${ctx.vikunjaUrl}/tasks/${task.id}`,
  };
}

/**
 * When the task has to be finished: the due date, else the end date. Users do not tell the two
 * fields apart, so overdue, today and "next 7 days" use this, never the due date alone.
 */
export function deadline(card: Pick<TaskCard, "due" | "end">): string | null {
  return card.due ?? card.end;
}

/** One line per task for the model-facing text summary. */
export function cardLine(card: TaskCard): string {
  const bits = [`#${card.id} ${card.title}`, `[${card.projectTitle}]`];
  if (card.done) bits.push("done");
  if (card.due) bits.push(`due ${card.due.slice(0, 10)}`);
  else if (card.end) bits.push(`ends ${card.end.slice(0, 10)}`);
  if (card.priority >= 3) bits.push(["", "", "", "high", "urgent", "do now"][card.priority]);
  if (card.percent > 0 && !card.done) bits.push(`${card.percent}%`);
  return bits.join(" · ");
}
