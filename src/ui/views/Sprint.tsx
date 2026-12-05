import { useState } from "react";
import type { SprintView } from "../../shared/views";
import { Empty, Progress } from "../components/bits";
import { Header } from "../components/Header";
import { count, dateRange, today } from "../lib/format";
import { useStore } from "../store";
import { Burndown } from "./Burndown";
import { Columns } from "./Columns";

export function Sprint({ view }: { view: SprintView }) {
  const store = useStore();
  if (!view.sprint || !view.stats) return <NoSprint view={view} />;
  const { sprint, stats } = view;
  const pct = stats.total ? Math.round((stats.done / stats.total) * 100) : 0;
  const state = sprint.state === "planned" ? `Starts ${dateRange(sprint.start, sprint.start)}` : sprint.state === "closed" ? "Closed" : `${count(stats.daysLeft, "day", "days")} left`;
  return (
    <>
      <Header title={sprint.name} context={`${dateRange(sprint.start, sprint.end)} · ${state}`} />
      <div className="sprint-summary">
        <div className="sprint-goal">
          <p className="eyebrow">Goal</p>
          <p className="goal-text">{sprint.goal || "No goal set. Ask in chat to set one."}</p>
          <div className="sprint-progress">
            <Progress value={pct} label="Sprint progress" />
            <span className="num">
              {stats.done} of {count(stats.total, "task", "tasks")} done
            </span>
          </div>
        </div>
        <Burndown sprint={sprint} stats={stats} />
      </div>
      <div className="planner">
        <Columns
          columns={view.columns}
          showProject
          backlog={view.backlog}
          onBacklogDrop={(card) => void store.setSprint(card, null)}
          onBacklogToColumn={(card) => void store.setSprint(card, sprint.id)}
          renderBacklog={(list) => (
            <section className="backlog" aria-label="Backlog">
              <h2 className="col-head">
                <span className="col-title">Backlog</span>
                <span className="col-count">{view.backlogTotal}</span>
              </h2>
              <p className="hint">Drag a task onto the board to add it to {sprint.name}.</p>
              {list}
              {view.backlogTotal > view.backlog.length ? <p className="hint">Showing the {view.backlog.length} highest-priority tasks.</p> : null}
            </section>
          )}
        />
      </div>
      {view.columns.length === 0 ? (
        <Empty title="This sprint has no tasks yet">Drag tasks from the backlog, or ask in chat to plan the sprint for you.</Empty>
      ) : null}
    </>
  );
}

function NoSprint({ view }: { view: SprintView }) {
  const store = useStore();
  const [name, setName] = useState(view.suggestedNext.name);
  const [start, setStart] = useState(view.suggestedNext.start || today());
  const [end, setEnd] = useState(view.suggestedNext.end);
  const [goal, setGoal] = useState("");
  return (
    <>
      <Header title="Sprints" context={`${count(view.backlogTotal, "task", "tasks")} in the backlog`} />
      <form
        className="start-sprint"
        onSubmit={(e) => {
          e.preventDefault();
          void store.createSprint({ name, start, end, goal: goal || undefined });
        }}
      >
        <p className="empty-title">No sprint is running</p>
        <p className="empty-text">A sprint is a fixed stretch of time with a goal. Tasks you add to it get a label in Vikunja, so it works across projects.</p>
        <div className="form-grid">
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label>
            Starts
            <input type="date" value={start} onChange={(e) => setStart(e.target.value)} required />
          </label>
          <label>
            Ends
            <input type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} required />
          </label>
          <label className="span-all">
            Goal
            <input value={goal} placeholder="What should be true when the sprint ends?" onChange={(e) => setGoal(e.target.value)} />
          </label>
        </div>
        <button type="submit" className="btn btn-primary" disabled={store.busy}>
          Start {name || "sprint"}
        </button>
      </form>
    </>
  );
}
