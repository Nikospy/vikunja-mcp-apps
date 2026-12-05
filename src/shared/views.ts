/**
 * Data contract between the server's show_* tools (structuredContent) and the UI.
 * Shared by both builds: keep it free of runtime imports.
 */

export interface LabelChip {
  id: number;
  title: string;
  color: string | null;
}

export interface Person {
  id: number;
  name: string;
}

export interface TaskCard {
  id: number;
  title: string;
  /** "#12" or "PRJ-12". */
  identifier: string;
  projectId: number;
  projectTitle: string;
  projectColor: string | null;
  done: boolean;
  doneAt: string | null;
  /** 0-5, see PRIORITY_LABELS. */
  priority: number;
  due: string | null;
  start: string | null;
  end: string | null;
  /** 0-100. */
  percent: number;
  labels: LabelChip[];
  assignees: Person[];
  color: string | null;
  /** Id of the sprint label, when the task is in a sprint. */
  sprintId: number | null;
  /** Kanban bucket in the task's own project, when known. */
  bucketId: number | null;
  position: number | null;
  /** Tasks this one must wait for (blocked + follows). */
  waitsFor: number[];
  repeats: boolean;
  hasDescription: boolean;
  url: string;
}

export type SprintState = "planned" | "active" | "closed";

export interface SprintInfo {
  id: number;
  name: string;
  start: string;
  end: string;
  goal: string;
  state: SprintState;
  color: string | null;
}

export interface SprintStats {
  total: number;
  done: number;
  /** Remaining open tasks at the end of each day of the sprint (up to today). */
  burndown: { date: string; remaining: number; ideal: number }[];
  daysLeft: number;
}

/** Where a column maps to in one project's kanban view. */
export interface BucketRef {
  projectId: number;
  viewId: number;
  bucketId: number;
}

export interface BoardColumn {
  /** Stable key: bucket id for a project board, normalized title for merged boards. */
  key: string;
  title: string;
  /** WIP limit, 0 = none. */
  limit: number;
  isDone: boolean;
  buckets: BucketRef[];
  tasks: TaskCard[];
}

export interface Dependency {
  from: number;
  to: number;
  kind: "precedes" | "blocking";
}

interface ViewBase {
  /** Vikunja web app base URL for links. */
  vikunjaUrl: string;
  timezone: string;
  generatedAt: string;
  /** Arguments that reproduce this view, so the UI can refresh it with the same tool. */
  source: { tool: string; args: Record<string, unknown> };
}

export interface DashboardView extends ViewBase {
  view: "dashboard";
  counts: { overdue: number; today: number; week: number; inProgress: number; doneWeek: number; open: number };
  overdue: TaskCard[];
  today: TaskCard[];
  upcoming: TaskCard[];
  inProgress: TaskCard[];
  projects: { id: number; title: string; color: string | null; open: number; overdue: number; doneWeek: number }[];
  sprint: (SprintInfo & { stats: SprintStats }) | null;
}

export interface BoardView extends ViewBase {
  view: "board";
  title: string;
  scope: { kind: "project"; projectId: number; viewId: number } | { kind: "sprint"; sprintId: number } | { kind: "filter"; filter: string };
  columns: BoardColumn[];
  sprint: SprintInfo | null;
  notes: string[];
}

export interface TimelineView extends ViewBase {
  view: "timeline";
  title: string;
  range: { start: string; end: string };
  tasks: TaskCard[];
  unscheduled: TaskCard[];
  dependencies: Dependency[];
  sprints: SprintInfo[];
}

export interface SprintView extends ViewBase {
  view: "sprint";
  /** null when no sprint exists yet (empty state). */
  sprint: SprintInfo | null;
  stats: SprintStats | null;
  columns: BoardColumn[];
  backlog: TaskCard[];
  backlogTotal: number;
  otherSprints: SprintInfo[];
  suggestedNext: { name: string; start: string; end: string };
  notes: string[];
}

export type GroupBy = "project" | "label" | "priority" | "status" | "assignee" | "due" | "sprint";

export interface TaskGroup {
  key: string;
  title: string;
  color: string | null;
  tasks: TaskCard[];
}

export interface ListView extends ViewBase {
  view: "list";
  title: string;
  groupBy: GroupBy;
  groups: TaskGroup[];
  total: number;
  truncated: boolean;
}

export type AnyView = DashboardView | BoardView | TimelineView | SprintView | ListView;

export const PRIORITY_LABELS = ["None", "Low", "Medium", "High", "Urgent", "Do now"] as const;
