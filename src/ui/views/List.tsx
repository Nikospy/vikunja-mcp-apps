import { useState } from "react";
import type { ListView } from "../../shared/views";
import { Row } from "../components/Card";
import { Empty } from "../components/bits";
import { Header, matches } from "../components/Header";
import { count } from "../lib/format";
import { useStore } from "../store";

const GROUP_NAMES: Record<string, string> = {
  project: "project",
  label: "label",
  priority: "priority",
  status: "status",
  assignee: "assignee",
  due: "due date",
  sprint: "sprint",
};

export function List({ view }: { view: ListView }) {
  const { query } = useStore();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  return (
    <>
      <Header title={view.title} context={`${count(view.total, "task", "tasks")} · grouped by ${GROUP_NAMES[view.groupBy]}`} />
      {view.total === 0 ? (
        <Empty title="No tasks match">Try a broader filter, or include done tasks.</Empty>
      ) : (
        <div className="groups">
          {view.groups.map((g) => {
            const visible = g.tasks.filter((c) => matches(query, c));
            if (query && visible.length === 0) return null;
            const open = !collapsed.has(g.key);
            return (
              <section key={g.key} className="group" aria-label={g.title}>
                <h2 className="group-head">
                  <button type="button" className="group-toggle" aria-expanded={open} onClick={() => toggle(g.key)}>
                    <span className={`chev${open ? " is-open" : ""}`} aria-hidden="true">
                      ›
                    </span>
                    {g.color ? <span className="dot" style={{ background: g.color }} aria-hidden="true" /> : null}
                    <span className="group-title">{g.title}</span>
                    <span className="col-count">{g.tasks.length}</span>
                  </button>
                </h2>
                {open ? (
                  <ul className="rows">
                    {visible.map((c) => (
                      <Row key={c.id} card={c} showProject={view.groupBy !== "project"} />
                    ))}
                  </ul>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
      {view.truncated ? <p className="notes">Showing the first 500 tasks. Narrow the filter to see the rest.</p> : null}
    </>
  );
}
