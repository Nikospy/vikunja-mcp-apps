/**
 * App state and the actions views call. Writes are optimistic: the view updates at once,
 * the tool call follows, and a failure rolls back and says so. Reversible actions offer Undo.
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import type { AnyView, BoardColumn, SprintView, TaskCard } from "../shared/views";
import type { Bridge, HostInfo } from "./bridge";
import { columnOf, findCard, moveInColumns, patchCard, positionBetween } from "./lib/model";

export interface Toast {
  id: number;
  text: string;
  tone: "normal" | "danger";
  undo?: () => void;
}

export interface Store {
  view: AnyView;
  host: HostInfo;
  selectedId: number | null;
  highlight: Set<number>;
  query: string;
  busy: boolean;
  toast: Toast | null;
  select(id: number | null): void;
  setHighlight(ids: number[]): void;
  setQuery(q: string): void;
  refresh(): Promise<void>;
  moveCard(id: number, toKey: string, index: number): Promise<void>;
  setDone(card: TaskCard, done: boolean): Promise<void>;
  updateTask(card: TaskCard, patch: Partial<Pick<TaskCard, "priority" | "due" | "start" | "end" | "title">>): Promise<void>;
  setSprint(card: TaskCard, sprintId: number | null): Promise<void>;
  createSprint(input: { name: string; start: string; end: string; goal?: string }): Promise<void>;
  ask(text: string): Promise<void>;
  open(url: string): Promise<void>;
  fullscreen(on: boolean): Promise<void>;
  dismissToast(): void;
}

const Ctx = createContext<Store | null>(null);

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside provider");
  return s;
}

const columnsOf = (v: AnyView): BoardColumn[] | null => (v.view === "board" || v.view === "sprint" ? v.columns : null);
const withColumns = (v: AnyView, columns: BoardColumn[]): AnyView => (v.view === "board" || v.view === "sprint" ? { ...v, columns } : v);

export function StoreProvider(props: {
  bridge: Bridge;
  initial: AnyView;
  host: HostInfo;
  onView: (v: AnyView) => void;
  children: ReactNode;
}) {
  const { bridge } = props;
  const [view, setViewState] = useState<AnyView>(props.initial);
  const viewRef = useRef(view);
  const setView = useCallback(
    (v: AnyView) => {
      viewRef.current = v;
      setViewState(v);
      props.onView(v);
    },
    [props],
  );
  if (props.initial !== viewRef.current && props.initial.generatedAt !== viewRef.current.generatedAt) {
    viewRef.current = props.initial;
  }
  const [selectedId, setSelected] = useState<number | null>(null);
  const [highlight, setHighlightState] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastId = useRef(0);

  const say = useCallback((text: string, tone: Toast["tone"] = "normal", undo?: () => void) => {
    const id = ++toastId.current;
    setToast({ id, text, tone, undo });
    window.setTimeout(() => setToast((t) => (t?.id === id ? null : t)), undo ? 6000 : 4000);
  }, []);

  /** Runs a tool call; on failure restores `rollback` and shows the error. */
  const run = useCallback(
    async (name: string, args: Record<string, unknown>, rollback: AnyView, failText: string) => {
      try {
        const r = await bridge.callTool(name, args);
        if (r.isError) throw new Error(errorText(r.text));
        return r;
      } catch (err) {
        setView(rollback);
        say(`${failText}: ${(err as Error).message}`, "danger");
        return null;
      }
    },
    [bridge, say, setView],
  );

  const refresh = useCallback(async () => {
    const src = viewRef.current.source;
    setBusy(true);
    try {
      const r = await bridge.callTool(src.tool, src.args);
      if (r.isError || !r.structured) throw new Error(errorText(r.text));
      setView(r.structured as unknown as AnyView);
    } catch (err) {
      say(`Could not refresh: ${(err as Error).message}`, "danger");
    } finally {
      setBusy(false);
    }
  }, [bridge, say, setView]);

  const moveCard = useCallback(
    async (id: number, toKey: string, index: number) => {
      const before = viewRef.current;
      const cols = columnsOf(before);
      if (!cols) return;
      const from = columnOf(cols, id);
      const card = findCard(before, id);
      const target = cols.find((c) => c.key === toKey);
      if (!card || !target) return;
      const bucket = target.buckets.find((b) => b.projectId === card.projectId);
      const nextCols = moveInColumns(cols, id, toKey, index);
      const placed = nextCols.find((c) => c.key === toKey)!.tasks;
      const at = placed.findIndex((t) => t.id === id);
      setView(withColumns(before, nextCols));

      if (!bucket) {
        // The task's project has no bucket with this name: only "done" can be expressed.
        if (target.isDone !== card.done) {
          const r = await run("vikunja_update_task", { id, done: target.isDone }, before, "Could not move the task");
          if (r) say(target.isDone ? `Done: ${card.title}` : `Reopened: ${card.title}`);
        } else {
          setView(before);
          say(`${card.projectTitle} has no "${target.title}" column, so this task cannot go there.`, "danger");
        }
        return;
      }
      const position = positionBetween(placed[at - 1], placed[at + 1]);
      const r = await run(
        "vikunja_ui_move_task",
        { task_id: id, project_id: bucket.projectId, view_id: bucket.viewId, bucket_id: bucket.bucketId, ...(position !== undefined ? { position } : {}) },
        before,
        "Could not move the task",
      );
      if (r && from && from.key !== toKey) {
        say(`Moved to ${target.title}`, "normal", () => {
          const fromBucket = from.buckets.find((b) => b.projectId === card.projectId);
          setView(before);
          if (fromBucket) void bridge.callTool("vikunja_ui_move_task", { task_id: id, project_id: fromBucket.projectId, view_id: fromBucket.viewId, bucket_id: fromBucket.bucketId });
        });
      }
    },
    [bridge, run, say, setView],
  );

  const setDone = useCallback(
    async (card: TaskCard, done: boolean) => {
      const before = viewRef.current;
      setView(patchCard(before, card.id, (c) => ({ ...c, done, doneAt: done ? new Date().toISOString() : null })));
      const r = await run("vikunja_update_task", { id: card.id, done }, before, "Could not update the task");
      if (r) {
        say(done ? `Done: ${card.title}` : `Reopened: ${card.title}`, "normal", () => {
          setView(before);
          void bridge.callTool("vikunja_update_task", { id: card.id, done: !done });
        });
      }
    },
    [bridge, run, say, setView],
  );

  const updateTask = useCallback(
    async (card: TaskCard, patch: Partial<Pick<TaskCard, "priority" | "due" | "start" | "end" | "title">>) => {
      const before = viewRef.current;
      setView(patchCard(before, card.id, (c) => ({ ...c, ...patch })));
      const args: Record<string, unknown> = { id: card.id };
      if (patch.priority !== undefined) args.priority = patch.priority;
      if (patch.title !== undefined) args.title = patch.title;
      // Day-precision edits: start of day for start, end of day for due/end (server applies the timezone).
      if (patch.due !== undefined) args.due_date = patch.due ? patch.due.slice(0, 10) : "";
      if (patch.start !== undefined) args.start_date = patch.start ? patch.start.slice(0, 10) : "";
      if (patch.end !== undefined) args.end_date = patch.end ? patch.end.slice(0, 10) : "";
      await run("vikunja_update_task", args, before, "Could not update the task");
    },
    [run, setView],
  );

  const setSprint = useCallback(
    async (card: TaskCard, sprintId: number | null) => {
      const before = viewRef.current;
      let next = patchCard(before, card.id, (c) => ({ ...c, sprintId }));
      if (next.view === "sprint" && next.sprint) {
        next = moveBetweenSprintAndBacklog(next, card, sprintId === next.sprint.id);
      }
      setView(next);
      const r =
        sprintId === null
          ? await run("vikunja_manage_sprint", { action: "remove_tasks", sprint: card.sprintId ?? "current", task_ids: [card.id] }, before, "Could not change the sprint")
          : await run("vikunja_manage_sprint", { action: "add_tasks", sprint: sprintId, task_ids: [card.id] }, before, "Could not change the sprint");
      if (r) say(sprintId === null ? `Moved to backlog: ${card.title}` : `Added to sprint: ${card.title}`);
      if (r && before.view === "sprint") void refresh();
    },
    [refresh, run, say, setView],
  );

  const createSprint = useCallback(
    async (input: { name: string; start: string; end: string; goal?: string }) => {
      setBusy(true);
      try {
        const r = await bridge.callTool("vikunja_manage_sprint", { action: "create", ...input });
        if (r.isError) throw new Error(errorText(r.text));
        const s = await bridge.callTool("vikunja_show_sprint", { sprint: input.name });
        if (s.structured) setView(s.structured as unknown as AnyView);
        say(`Started ${input.name}`);
      } catch (err) {
        say(`Could not create the sprint: ${(err as Error).message}`, "danger");
      } finally {
        setBusy(false);
      }
    },
    [bridge, say, setView],
  );

  const store = useMemo<Store>(
    () => ({
      view,
      host: props.host,
      selectedId,
      highlight,
      query,
      busy,
      toast,
      select: (id) => {
        setSelected(id);
        const card = id !== null ? findCard(viewRef.current, id) : undefined;
        if (card) void bridge.updateContext(`The user is looking at task #${card.id} "${card.title}" (${card.projectTitle}) in the Vikunja view.`);
      },
      setHighlight: (ids) => setHighlightState(new Set(ids)),
      setQuery,
      refresh,
      moveCard,
      setDone,
      updateTask,
      setSprint,
      createSprint,
      ask: (text) => bridge.sendMessage(text),
      open: (url) => bridge.openLink(url),
      fullscreen: (on) => bridge.setDisplayMode(on ? "fullscreen" : "inline"),
      dismissToast: () => setToast(null),
    }),
    [view, props.host, selectedId, highlight, query, busy, toast, bridge, refresh, moveCard, setDone, updateTask, setSprint, createSprint],
  );
  return <Ctx.Provider value={store}>{props.children}</Ctx.Provider>;
}

function moveBetweenSprintAndBacklog(view: SprintView, card: TaskCard, intoSprint: boolean): SprintView {
  if (intoSprint) {
    const backlog = view.backlog.filter((c) => c.id !== card.id);
    const columns = view.columns.map((col, i) => (i === 0 && !col.tasks.some((t) => t.id === card.id) ? { ...col, tasks: [{ ...card, sprintId: view.sprint!.id }, ...col.tasks] } : col));
    return { ...view, backlog, columns };
  }
  const columns = view.columns.map((col) => ({ ...col, tasks: col.tasks.filter((t) => t.id !== card.id) }));
  return { ...view, columns, backlog: [{ ...card, sprintId: null }, ...view.backlog] };
}

function errorText(text: string): string {
  try {
    const parsed = JSON.parse(text);
    return parsed.error ?? text;
  } catch {
    return text || "unknown error";
  }
}
