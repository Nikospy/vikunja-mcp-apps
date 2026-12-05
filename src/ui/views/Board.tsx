import type { BoardView } from "../../shared/views";
import { Empty } from "../components/bits";
import { Header } from "../components/Header";
import { count, dateRange } from "../lib/format";
import { Columns } from "./Columns";

export function Board({ view }: { view: BoardView }) {
  const total = view.columns.reduce((n, c) => n + c.tasks.length, 0);
  const open = view.columns.filter((c) => !c.isDone).reduce((n, c) => n + c.tasks.length, 0);
  const context = [
    view.sprint ? dateRange(view.sprint.start, view.sprint.end) : null,
    view.scope.kind === "project" ? "Project board" : view.scope.kind === "sprint" ? "Sprint board" : "Filtered board",
    count(open, "open task", "open tasks"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Header title={view.title} context={context} />
      {view.sprint?.goal ? <p className="goal">{view.sprint.goal}</p> : null}
      {total === 0 && view.columns.length === 0 ? (
        <Empty title="Nothing on this board yet">
          {view.scope.kind === "sprint" ? "Add tasks to the sprint from the sprint planner or by asking in chat." : "Create a task in this project to see it here."}
        </Empty>
      ) : (
        <Columns columns={view.columns} showProject={view.scope.kind !== "project"} />
      )}
      {view.notes.length ? (
        <ul className="notes">
          {view.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
