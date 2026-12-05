/** Small presentational pieces: icons, priority, due date, people, progress, empty state, toast. */
import type { ReactNode } from "react";
import type { LabelChip, Person, TaskCard } from "../../shared/views";
import { PRIORITY_LABELS } from "../../shared/views";
import { dueInfo, initials } from "../lib/format";
import { useVisibleRect } from "../lib/visible";
import { useStore } from "../store";

const PATHS: Record<string, string> = {
  check: "M3.5 8.5l3 3 6-7",
  refresh: "M13 3v3.5H9.5M3 13V9.5h3.5M12.2 6.5A5 5 0 003.6 5M3.8 9.5a5 5 0 008.6 1.5",
  expand: "M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5L9 7M2.5 13.5L7 9",
  collapse: "M13 7H9V3M3 9h4v4M9 7l4.5-4.5M7 9l-4.5 4.5",
  close: "M4 4l8 8M12 4l-8 8",
  external: "M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v3a1 1 0 01-1 1H3.5a1 1 0 01-1-1V5a1 1 0 011-1h3",
  repeat: "M11 2.5l2 2-2 2M13 4.5H5.5a3 3 0 00-3 3M5 13.5l-2-2 2-2M3 11.5h7.5a3 3 0 003-3",
  chat: "M2.5 4a1.5 1.5 0 011.5-1.5h8A1.5 1.5 0 0113.5 4v5.5A1.5 1.5 0 0112 11H6.5l-3 2.5V11h0A1 1 0 012.5 10z",
  search: "M7 12A5 5 0 107 2a5 5 0 000 10zM10.5 10.5l3 3",
  doc: "M4 2.5h5.5l2.5 2.5v8.5H4zM6 7.5h4M6 10h4",
  plus: "M8 3v10M3 8h10",
  arrowRight: "M3 8h10M9 4l4 4-4 4",
};

export function Icon({ name, size = 16, label }: { name: keyof typeof PATHS | string; size?: number; label?: string }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden={label ? undefined : true} role={label ? "img" : undefined} aria-label={label}>
      <path d={PATHS[name] ?? ""} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Priority as bars (low → high) or a filled mark for urgent and "do now"; always with a text label for AT. */
export function Priority({ value, withText = false }: { value: number; withText?: boolean }) {
  if (!value) return null;
  const label = PRIORITY_LABELS[value];
  if (value >= 4) {
    return (
      <span className={`prio prio-urgent${value === 5 ? " prio-now" : ""}`} title={`Priority: ${label}`}>
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
          <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor" />
          <path d="M7 3.8v4M7 10v.2" stroke="var(--bg)" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        {withText ? <span>{label}</span> : <span className="sr-only">Priority: {label}</span>}
      </span>
    );
  }
  return (
    <span className="prio" title={`Priority: ${label}`}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <rect key={i} x={2 + i * 4} y={9 - i * 3} width="2.5" height={3 + i * 3} rx="1" fill="currentColor" opacity={i < value ? 1 : 0.25} />
        ))}
      </svg>
      {withText ? <span>{label}</span> : <span className="sr-only">Priority: {label}</span>}
    </span>
  );
}

/** The deadline chip: due date, else end date (the same rule the dashboard counts by). */
export function Due({ card }: { card: Pick<TaskCard, "due" | "end" | "done"> }) {
  const when = card.due ?? card.end;
  const info = dueInfo(when, card.done);
  if (!info) return null;
  return (
    <span className={`due due-${info.tone}`} title={`${card.due ? "Due" : "Ends"} ${when?.slice(0, 10)}`}>
      {info.label}
    </span>
  );
}

export function People({ people, max = 2 }: { people: Person[]; max?: number }) {
  if (!people.length) return null;
  const shown = people.slice(0, max);
  return (
    <span className="people" title={people.map((p) => p.name).join(", ")}>
      {shown.map((p) => (
        <span key={p.id} className="avatar" aria-label={p.name}>
          {initials(p.name)}
        </span>
      ))}
      {people.length > max ? <span className="avatar avatar-more">+{people.length - max}</span> : null}
    </span>
  );
}

export function Labels({ labels, max = 2 }: { labels: LabelChip[]; max?: number }) {
  if (!labels.length) return null;
  return (
    <span className="labels">
      {labels.slice(0, max).map((l) => (
        <span key={l.id} className="label">
          <span className="dot" style={{ background: l.color ?? "var(--text-3)" }} aria-hidden="true" />
          {l.title}
        </span>
      ))}
      {labels.length > max ? <span className="label label-more">+{labels.length - max}</span> : null}
    </span>
  );
}

export function ProjectTag({ card }: { card: Pick<TaskCard, "projectTitle" | "projectColor"> }) {
  return (
    <span className="project-tag">
      <span className="dot" style={{ background: card.projectColor ?? "var(--text-3)" }} aria-hidden="true" />
      {card.projectTitle}
    </span>
  );
}

export function Progress({ value, label }: { value: number; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  return (
    <span className="progress" role="progressbar" aria-valuenow={v} aria-valuemin={0} aria-valuemax={100} aria-label={label ?? "Progress"}>
      <span className="progress-fill" style={{ width: `${v}%` }} />
    </span>
  );
}

export function DoneBox({ card }: { card: TaskCard }) {
  const { setDone } = useStore();
  return (
    <button
      type="button"
      className={`donebox${card.done ? " is-done" : ""}`}
      aria-pressed={card.done}
      aria-label={card.done ? `Reopen ${card.title}` : `Mark ${card.title} done`}
      onClick={(e) => {
        e.stopPropagation();
        void setDone(card, !card.done);
      }}
    >
      {card.done ? <Icon name="check" size={12} /> : null}
    </button>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children ? <p className="empty-text">{children}</p> : null}
      {action}
    </div>
  );
}

export function ToastView() {
  const { toast, dismissToast } = useStore();
  const visible = useVisibleRect();
  if (!toast) return null;
  return (
    <div className={`toast toast-${toast.tone}`} role="status" aria-live="polite" style={{ top: Math.max(visible.top + 16, visible.bottom - 64) }}>
      <span>{toast.text}</span>
      {toast.undo ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            toast.undo?.();
            dismissToast();
          }}
        >
          Undo
        </button>
      ) : null}
    </div>
  );
}
