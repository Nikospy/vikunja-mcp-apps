/** Side panel for the selected task: the few edits worth doing without leaving the chat. */
import { useEffect, useRef } from "react";
import type { AnyView, SprintInfo } from "../../shared/views";
import { PRIORITY_LABELS } from "../../shared/views";
import { dayOf, longDay } from "../lib/format";
import { findCard } from "../lib/model";
import { useVisibleRect } from "../lib/visible";
import { useStore } from "../store";
import { Icon, Labels, People, ProjectTag } from "./bits";

function sprintsOf(view: AnyView): SprintInfo[] {
  if (view.view === "sprint") return [view.sprint, ...view.otherSprints].filter((s): s is SprintInfo => Boolean(s));
  if (view.view === "timeline") return view.sprints;
  if (view.view === "board" && view.sprint) return [view.sprint];
  if (view.view === "dashboard" && view.sprint) return [view.sprint];
  return [];
}

export function Detail() {
  const store = useStore();
  const { view, selectedId, select } = store;
  const card = selectedId !== null ? findCard(view, selectedId) : undefined;
  const closeRef = useRef<HTMLButtonElement>(null);
  const visible = useVisibleRect();
  const wide = window.matchMedia("(min-width: 900px)").matches;

  useEffect(() => {
    if (card) closeRef.current?.focus();
  }, [card?.id]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && select(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [select]);

  if (!card) return null;
  const sprints = sprintsOf(view).filter((s) => s.state !== "closed");

  return (
    <aside className="detail" aria-label={`Task ${card.identifier}`} style={wide ? { top: Math.max(16, visible.top + 16) } : { top: Math.max(visible.top, visible.bottom - Math.min(560, (visible.bottom - visible.top) * 0.75)) }}>
      <div className="detail-head">
        <span className="ident">{card.identifier}</span>
        <ProjectTag card={card} />
        <button ref={closeRef} type="button" className="icon-btn detail-close" aria-label="Close details" onClick={() => select(null)}>
          <Icon name="close" />
        </button>
      </div>
      <h2 className="detail-title">{card.title}</h2>

      <button type="button" className={card.done ? "btn" : "btn btn-primary"} onClick={() => void store.setDone(card, !card.done)}>
        <Icon name="check" /> {card.done ? "Reopen task" : "Mark done"}
      </button>

      <dl className="fields">
        <div className="field">
          <dt>
            <label htmlFor="f-prio">Priority</label>
          </dt>
          <dd>
            <select id="f-prio" value={card.priority} onChange={(e) => void store.updateTask(card, { priority: Number(e.target.value) })}>
              {PRIORITY_LABELS.map((l, i) => (
                <option key={l} value={i}>
                  {l}
                </option>
              ))}
            </select>
          </dd>
        </div>
        <div className="field">
          <dt>
            <label htmlFor="f-due">Due</label>
          </dt>
          <dd>
            <input id="f-due" type="date" value={card.due ? dayOf(card.due) : ""} onChange={(e) => void store.updateTask(card, { due: e.target.value || null })} />
          </dd>
        </div>
        {card.start || card.end ? (
          <div className="field">
            <dt>Scheduled</dt>
            <dd className="field-text">
              {card.start ? longDay(dayOf(card.start)) : "…"} – {card.end ? longDay(dayOf(card.end)) : "…"}
            </dd>
          </div>
        ) : null}
        {sprints.length ? (
          <div className="field">
            <dt>
              <label htmlFor="f-sprint">Sprint</label>
            </dt>
            <dd>
              <select
                id="f-sprint"
                value={card.sprintId ?? ""}
                onChange={(e) => void store.setSprint(card, e.target.value ? Number(e.target.value) : null)}
              >
                <option value="">Backlog</option>
                {sprints.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </dd>
          </div>
        ) : null}
        {card.labels.length ? (
          <div className="field">
            <dt>Labels</dt>
            <dd>
              <Labels labels={card.labels} max={8} />
            </dd>
          </div>
        ) : null}
        {card.assignees.length ? (
          <div className="field">
            <dt>Assignees</dt>
            <dd className="field-text">
              <People people={card.assignees} max={5} /> {card.assignees.map((a) => a.name).join(", ")}
            </dd>
          </div>
        ) : null}
        {card.percent > 0 ? (
          <div className="field">
            <dt>Progress</dt>
            <dd className="field-text">{card.percent}%</dd>
          </div>
        ) : null}
      </dl>

      <div className="detail-actions">
        <button type="button" className="btn" onClick={() => void store.ask(`Let's work on task #${card.id} "${card.title}" (${card.projectTitle}). Show me the details and suggest the next step.`)}>
          <Icon name="chat" /> Discuss in chat
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => void store.open(card.url)}>
          <Icon name="external" /> Open in Vikunja
        </button>
      </div>
    </aside>
  );
}
