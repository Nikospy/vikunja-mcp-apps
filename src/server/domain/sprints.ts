/**
 * Sprints on top of Vikunja, which has none natively.
 *
 * A sprint is a label whose description starts with a marker line:
 *   Sprint 2026-12-01 → 2026-12-14 · State: active · Goal: Ship onboarding
 * The label's title is the sprint name, its color the sprint color. Labels are
 * global in Vikunja, so a sprint can span projects, like a Linear cycle.
 * "In the sprint" = the task carries the label. Backlog = open tasks with no sprint label.
 *
 * The description is kept on one line because Vikunja's markdown output collapses newlines.
 */
import type { SprintInfo, SprintState, SprintStats, TaskCard } from "../../shared/views.js";
import type { VLabel } from "../vikunja/types.js";
import { addDays, dayIn, daysBetween } from "./dates.js";

const MARKER = /Sprint\s+(\d{4}-\d{2}-\d{2})\s*(?:→|->|–|\.\.|to)\s*(\d{4}-\d{2}-\d{2})/i;

export function isSprintLabel(label: Pick<VLabel, "description">): boolean {
  return MARKER.test(stripHtml(label.description ?? ""));
}

function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}

export function formatSprintDescription(s: { start: string; end: string; state?: SprintState; goal?: string }): string {
  const parts = [`Sprint ${s.start} → ${s.end}`];
  if (s.state === "closed") parts.push("State: closed");
  if (s.goal?.trim()) parts.push(`Goal: ${s.goal.trim().replace(/\s+/g, " ")}`);
  return parts.join(" · ");
}

/** State from dates, unless the sprint was explicitly closed. */
export function sprintState(start: string, end: string, closed: boolean, today: string): SprintState {
  if (closed) return "closed";
  if (today < start) return "planned";
  return "active";
}

export function parseSprint(label: VLabel, today: string): SprintInfo | null {
  const text = stripHtml(label.description ?? "");
  const m = text.match(MARKER);
  if (!m) return null;
  const closed = /State:\s*closed/i.test(text);
  const goal = text.match(/Goal:\s*(.*)$/i)?.[1]?.trim() ?? "";
  const color = label.hex_color && /^#?[0-9a-f]{6}$/i.test(label.hex_color) ? `#${label.hex_color.replace(/^#/, "").toLowerCase()}` : null;
  return { id: label.id, name: label.title, start: m[1], end: m[2], goal, state: sprintState(m[1], m[2], closed, today), color };
}

export function listSprints(labels: VLabel[], timezone: string): SprintInfo[] {
  const today = dayIn(timezone);
  return labels
    .map((l) => parseSprint(l, today))
    .filter((s): s is SprintInfo => s !== null)
    .sort((a, b) => a.start.localeCompare(b.start));
}

/**
 * The sprint "current" refers to: the active one that contains today, else the
 * active one that started most recently, else the next planned one.
 */
export function currentSprint(sprints: SprintInfo[], timezone: string): SprintInfo | undefined {
  const today = dayIn(timezone);
  const active = sprints.filter((s) => s.state === "active");
  return (
    active.find((s) => s.start <= today && today <= s.end) ??
    active.sort((a, b) => b.start.localeCompare(a.start))[0] ??
    sprints.filter((s) => s.state === "planned").sort((a, b) => a.start.localeCompare(b.start))[0]
  );
}

export type SprintRef = number | string | undefined;

/** Resolves "current", "next", "previous", an id or a (case-insensitive) name. */
export function resolveSprint(sprints: SprintInfo[], ref: SprintRef, timezone: string): SprintInfo | undefined {
  if (ref === undefined || ref === null || ref === "" || ref === "current") return currentSprint(sprints, timezone);
  if (typeof ref === "number" || /^\d+$/.test(String(ref))) return sprints.find((s) => s.id === Number(ref));
  const today = dayIn(timezone);
  if (ref === "next") return sprints.filter((s) => s.state === "planned" && s.start > today).sort((a, b) => a.start.localeCompare(b.start))[0];
  if (ref === "previous") return [...sprints].filter((s) => s.end < today || s.state === "closed").sort((a, b) => b.end.localeCompare(a.end))[0];
  const name = String(ref).toLowerCase().trim();
  return sprints.find((s) => s.name.toLowerCase() === name) ?? sprints.find((s) => s.name.toLowerCase().includes(name));
}

/** Suggested name for a new sprint: "Sprint N+1" after the highest numbered one. */
export function nextSprintName(sprints: SprintInfo[]): string {
  const numbers = sprints.map((s) => Number(s.name.match(/(\d+)\s*$/)?.[1])).filter((n) => Number.isFinite(n));
  return `Sprint ${numbers.length ? Math.max(...numbers) + 1 : 1}`;
}

/**
 * Progress and burndown. Remaining on a day = tasks in the sprint not done by the end of
 * that day. Scope changes are not tracked (Vikunja has no label history), so the line
 * reflects the sprint's current task set.
 */
export function sprintStats(sprint: SprintInfo, tasks: TaskCard[], timezone: string): SprintStats {
  const today = dayIn(timezone);
  const total = tasks.length;
  const done = tasks.filter((t) => t.done).length;
  const length = Math.max(1, daysBetween(sprint.start, sprint.end));
  const lastDay = today < sprint.end ? today : sprint.end;
  const burndown: SprintStats["burndown"] = [];
  for (let day = sprint.start, i = 0; day <= lastDay && i <= 366; day = addDays(day, 1), i++) {
    const doneBy = tasks.filter((t) => t.done && t.doneAt && dayIn(timezone, new Date(t.doneAt)) <= day).length;
    burndown.push({ date: day, remaining: total - doneBy, ideal: Math.max(0, Math.round((total * (1 - i / length)) * 10) / 10) });
  }
  return { total, done, burndown, daysLeft: Math.max(0, daysBetween(today, sprint.end)) };
}
