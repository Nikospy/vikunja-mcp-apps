/** A task as a board card and as a list row. */
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { TaskCard } from "../../shared/views";
import { useStore } from "../store";
import { DoneBox, Due, Icon, Labels, People, Priority, Progress, ProjectTag } from "./bits";

export function CardBody({ card, showProject }: { card: TaskCard; showProject: boolean }) {
  return (
    <>
      <span className="card-title">{card.title}</span>
      <span className="card-meta">
        <span className="ident">{card.identifier}</span>
        <Priority value={card.priority} />
        <Due card={card} />
        {card.repeats ? (
          <span className="meta-icon" title="Repeats">
            <Icon name="repeat" size={12} label="Repeats" />
          </span>
        ) : null}
        {showProject ? <ProjectTag card={card} /> : null}
        <Labels labels={card.labels} />
        <People people={card.assignees} />
      </span>
      {card.percent > 0 && !card.done ? <Progress value={card.percent} /> : null}
    </>
  );
}

export function SortableCard({ card, showProject }: { card: TaskCard; showProject: boolean }) {
  const { select, selectedId, highlight } = useStore();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id, data: { card } });
  const cls = ["card", card.done && "is-done", selectedId === card.id && "is-selected", highlight.has(card.id) && "is-highlight", isDragging && "is-dragging"]
    .filter(Boolean)
    .join(" ");
  return (
    <li
      ref={setNodeRef}
      className={cls}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-label={`${card.title}, ${card.identifier}. Press space to pick up, arrows to move.`}
      onClick={() => select(card.id)}
      onKeyDown={(e) => {
        listeners?.onKeyDown?.(e);
        if (e.key === "Enter") select(card.id);
      }}
    >
      <CardBody card={card} showProject={showProject} />
    </li>
  );
}

export function Row({ card, showProject = true }: { card: TaskCard; showProject?: boolean }) {
  const { select, selectedId, highlight } = useStore();
  const cls = ["row", card.done && "is-done", selectedId === card.id && "is-selected", highlight.has(card.id) && "is-highlight"].filter(Boolean).join(" ");
  return (
    <li className={cls}>
      <DoneBox card={card} />
      <button type="button" className="row-main" onClick={() => select(card.id)}>
        <span className="row-title">{card.title}</span>
        <span className="card-meta">
          <span className="ident">{card.identifier}</span>
          <Priority value={card.priority} />
          <Due card={card} />
          {showProject ? <ProjectTag card={card} /> : null}
          <Labels labels={card.labels} />
          <People people={card.assignees} />
          {card.percent > 0 && !card.done ? <span className="pct">{card.percent}%</span> : null}
        </span>
      </button>
    </li>
  );
}
