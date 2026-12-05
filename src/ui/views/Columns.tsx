/**
 * Kanban columns with drag and drop (mouse, touch and keyboard), shared by the board and the
 * sprint planner. An optional backlog list joins the same drag context.
 */
import {
  type CollisionDetection,
  closestCorners,
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useState, type ReactNode } from "react";
import type { BoardColumn, TaskCard } from "../../shared/views";
import { CardBody, SortableCard } from "../components/Card";
import { matches } from "../components/Header";
import { useStore } from "../store";

export const BACKLOG_KEY = "__backlog";

/**
 * What is under the pointer wins. closestCorners alone compares the dragged card's corners, so a
 * full-width backlog card dropped on a narrow column still "lands" back in the backlog.
 * Keyboard drags have no pointer and fall back to corners.
 */
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : closestCorners(args);
};

function Column({ col, showProject, query }: { col: BoardColumn; showProject: boolean; query: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${col.key}`, data: { columnKey: col.key } });
  const visible = col.tasks.filter((t) => matches(query, t));
  const over = col.limit > 0 && col.tasks.length > col.limit;
  return (
    <section className={`col${isOver ? " is-over" : ""}`} aria-label={`${col.title}, ${col.tasks.length} tasks`}>
      <h2 className="col-head">
        <span className="col-title">{col.title}</span>
        <span className={`col-count${over ? " is-over-limit" : ""}`}>
          {col.tasks.length}
          {col.limit > 0 ? ` / ${col.limit}` : ""}
          {over ? <span className="sr-only"> (over the limit)</span> : null}
        </span>
      </h2>
      <SortableContext id={col.key} items={visible.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ul ref={setNodeRef} className="col-list">
          {visible.map((t) => (
            <SortableCard key={t.id} card={t} showProject={showProject} />
          ))}
          {visible.length === 0 ? <li className="col-empty">{query ? "No matches" : col.isDone ? "Nothing finished yet" : "Drop tasks here"}</li> : null}
        </ul>
      </SortableContext>
    </section>
  );
}

export function Columns({
  columns,
  showProject,
  backlog,
  onBacklogDrop,
  onBacklogToColumn,
  renderBacklog,
}: {
  columns: BoardColumn[];
  showProject: boolean;
  backlog?: TaskCard[];
  onBacklogDrop?: (card: TaskCard) => void;
  onBacklogToColumn?: (card: TaskCard) => void;
  renderBacklog?: (children: ReactNode) => ReactNode;
}) {
  const { moveCard, query } = useStore();
  const [active, setActive] = useState<TaskCard | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const keyOfCard = (id: number): string | undefined => {
    if (backlog?.some((t) => t.id === id)) return BACKLOG_KEY;
    return columns.find((c) => c.tasks.some((t) => t.id === id))?.key;
  };

  const onStart = (e: DragStartEvent) => setActive((e.active.data.current?.card as TaskCard) ?? null);
  const onEnd = (e: DragEndEvent) => {
    setActive(null);
    const { active: a, over } = e;
    if (!over) return;
    const id = Number(a.id);
    const card = a.data.current?.card as TaskCard | undefined;
    if (!card) return;
    const from = keyOfCard(id);
    const overKey = (over.data.current?.columnKey as string | undefined) ?? (typeof over.id === "number" ? keyOfCard(over.id) : undefined) ?? keyOfCard(Number(over.id));
    if (!overKey) return;

    if (overKey === BACKLOG_KEY) {
      if (from !== BACKLOG_KEY) onBacklogDrop?.(card);
      return;
    }
    if (from === BACKLOG_KEY) {
      onBacklogToColumn?.(card);
      return;
    }
    const target = columns.find((c) => c.key === overKey)!;
    const overIndex = target.tasks.findIndex((t) => t.id === Number(over.id));
    let index = overIndex >= 0 ? overIndex : target.tasks.length;
    if (from === overKey) {
      const current = target.tasks.findIndex((t) => t.id === id);
      if (current === index || overIndex < 0) return;
    }
    void moveCard(id, overKey, index);
  };

  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onStart} onDragEnd={onEnd} onDragCancel={() => setActive(null)}>
      {backlog && renderBacklog ? renderBacklog(<BacklogList cards={backlog} query={query} />) : null}
      <div className="cols" role="list">
        {columns.map((col) => (
          <Column key={col.key} col={col} showProject={showProject} query={query} />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>{active ? <div className="card is-overlay"><CardBody card={active} showProject={showProject} /></div> : null}</DragOverlay>
    </DndContext>
  );
}

function BacklogList({ cards, query }: { cards: TaskCard[]; query: string }) {
  const { setNodeRef, isOver } = useDroppable({ id: `col:${BACKLOG_KEY}`, data: { columnKey: BACKLOG_KEY } });
  const visible = cards.filter((t) => matches(query, t));
  return (
    <SortableContext id={BACKLOG_KEY} items={visible.map((t) => t.id)} strategy={verticalListSortingStrategy}>
      <ul ref={setNodeRef} className={`col-list backlog-list${isOver ? " is-over" : ""}`}>
        {visible.map((t) => (
          <SortableCard key={t.id} card={t} showProject />
        ))}
        {visible.length === 0 ? <li className="col-empty">{query ? "No matches" : "The backlog is empty"}</li> : null}
      </ul>
    </SortableContext>
  );
}
