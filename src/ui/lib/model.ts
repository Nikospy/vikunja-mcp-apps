/** Pure helpers over view payloads: find and patch task cards wherever a view keeps them. */
import type { AnyView, BoardColumn, TaskCard } from "../../shared/views";

export function allCards(view: AnyView): TaskCard[] {
  switch (view.view) {
    case "dashboard":
      return dedupe([...view.overdue, ...view.today, ...view.upcoming, ...view.inProgress]);
    case "board":
      return view.columns.flatMap((c) => c.tasks);
    case "timeline":
      return [...view.tasks, ...view.unscheduled];
    case "sprint":
      return [...view.columns.flatMap((c) => c.tasks), ...view.backlog];
    case "list":
      return dedupe(view.groups.flatMap((g) => g.tasks));
  }
}

function dedupe(cards: TaskCard[]): TaskCard[] {
  const seen = new Set<number>();
  return cards.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
}

export function findCard(view: AnyView, id: number): TaskCard | undefined {
  return allCards(view).find((c) => c.id === id);
}

/** Returns a copy of the view with `fn` applied to every card with this id. */
export function patchCard(view: AnyView, id: number, fn: (c: TaskCard) => TaskCard): AnyView {
  const map = (cards: TaskCard[]) => cards.map((c) => (c.id === id ? fn(c) : c));
  const mapCols = (cols: BoardColumn[]) => cols.map((col) => ({ ...col, tasks: map(col.tasks) }));
  switch (view.view) {
    case "dashboard":
      return { ...view, overdue: map(view.overdue), today: map(view.today), upcoming: map(view.upcoming), inProgress: map(view.inProgress) };
    case "board":
      return { ...view, columns: mapCols(view.columns) };
    case "timeline":
      return { ...view, tasks: map(view.tasks), unscheduled: map(view.unscheduled) };
    case "sprint":
      return { ...view, columns: mapCols(view.columns), backlog: map(view.backlog) };
    case "list":
      return { ...view, groups: view.groups.map((g) => ({ ...g, tasks: map(g.tasks) })) };
  }
}

/** Moves a card to another column at an index (optimistic board update). */
export function moveInColumns(columns: BoardColumn[], id: number, toKey: string, index: number): BoardColumn[] {
  let card: TaskCard | undefined;
  const without = columns.map((col) => {
    const found = col.tasks.find((t) => t.id === id);
    if (found) card = found;
    return { ...col, tasks: col.tasks.filter((t) => t.id !== id) };
  });
  if (!card) return columns;
  return without.map((col) => {
    if (col.key !== toKey) return col;
    const tasks = [...col.tasks];
    const moved = { ...card!, done: col.isDone ? true : card!.done && !col.isDone ? false : card!.done };
    tasks.splice(Math.max(0, Math.min(index, tasks.length)), 0, moved);
    return { ...col, tasks };
  });
}

/** Float position between neighbours, Vikunja-style (positions are sparse floats). */
export function positionBetween(before: TaskCard | undefined, after: TaskCard | undefined): number | undefined {
  const a = before?.position ?? undefined;
  const b = after?.position ?? undefined;
  if (a !== undefined && b !== undefined) return (a + b) / 2;
  if (a !== undefined) return a + 65536;
  if (b !== undefined) return b / 2;
  return undefined;
}

export function columnOf(columns: BoardColumn[], id: number): BoardColumn | undefined {
  return columns.find((c) => c.tasks.some((t) => t.id === id));
}
