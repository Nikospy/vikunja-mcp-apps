import { useState } from "react";
import type { SprintView } from "../../shared/views";
import { Empty, Progress } from "../components/bits";
import { Header } from "../components/Header";
import { count, dateRange, today } from "../lib/format";
import { useStore } from "../store";
import { Burndown } from "./Burndown";
import { Columns } from "./Columns";

type BacklogScope = "sprint" | "all" | number;

/** Backlog projects with counts, and the default scope: the sprint's own projects when the backlog has any. */
function backlogScopes(view: SprintView) {
  const counts = new Map<number, { title: string; n: number }>();
  for (const c of view.backlog) counts.set(c.projectId, { title: c.projectTitle, n: (counts.get(c.projectId)?.n ?? 0) + 1 });
  const inSprint = new Set(view.columns.flatMap((col) => col.tasks.map((t) => t.projectId)));
  const sprintN = view.backlog.filter((c) => inSprint.has(c.projectId)).length;
  const projects = [...counts.entries()].sort((a, b) => b[1].n - a[1].n);
  const fallback: BacklogScope = sprintN > 0 && sprintN < view.backlog.length ? "sprint" : "all";
  return { projects, inSprint, sprintN, fallback };
}

export function Sprint({ view }: { view: SprintView }) {
  const store = useStore();
  const scopes = backlogScopes(view);
  const [scope, setScope] = useState<BacklogScope>(scopes.fallback);
  if (!view.sprint || !view.stats) return <NoSprint view={view} />;
  const { sprint, stats } = view;
  const backlog = view.backlog.filter((c) => (scope === "all" ? true : scope === "sprint" ? scopes.inSprint.has(c.projectId) : c.projectId === scope));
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
          backlog={backlog}
          onBacklogDrop={(card) => void store.setSprint(card, null)}
          onBacklogToColumn={(card) => void store.setSprint(card, sprint.id)}
          renderBacklog={(list) => (
            <section className="backlog" aria-label="Backlog">
              <h2 className="col-head">
                <span className="col-title">Backlog</span>
                <span className="col-count">{scope === "all" ? view.backlogTotal : backlog.length}</span>
              </h2>
              {scopes.projects.length > 1 ? (
                <label className="backlog-scope">
                  <span className="sr-only">Show backlog from</span>
                  <select value={String(scope)} onChange={(e) => setScope(e.target.value === "all" || e.target.value === "sprint" ? e.target.value : Number(e.target.value))}>
                    {scopes.sprintN > 0 && scopes.sprintN < view.backlog.length ? <option value="sprint">Projects in this sprint ({scopes.sprintN})</option> : null}
                    <option value="all">All projects ({view.backlogTotal})</option>
                    {scopes.projects.map(([id, p]) => (
                      <option key={id} value={id}>
                        {p.title} ({p.n})
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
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
