import type { DashboardView, TaskCard } from "../../shared/views";
import { Row } from "../components/Card";
import { Empty, Progress } from "../components/bits";
import { Header, matches } from "../components/Header";
import { count, dateRange, longDay, today } from "../lib/format";
import { useStore } from "../store";
import { Burndown } from "./Burndown";

function Section({ title, cards, emptyText }: { title: string; cards: TaskCard[]; emptyText: string }) {
  const { query } = useStore();
  const visible = cards.filter((c) => matches(query, c));
  return (
    <section className="section" aria-label={title}>
      <h2 className="section-title">
        {title} <span className="col-count">{cards.length}</span>
      </h2>
      {visible.length ? (
        <ul className="rows">
          {visible.map((c) => (
            <Row key={c.id} card={c} />
          ))}
        </ul>
      ) : (
        <p className="hint">{query ? "No matches" : emptyText}</p>
      )}
    </section>
  );
}

export function Dashboard({ view }: { view: DashboardView }) {
  const { counts } = view;
  const focus = [...view.overdue, ...view.today];
  // Each task appears once: "In progress" lists only what the sections above do not.
  const listed = new Set([...focus, ...view.upcoming].map((c) => c.id));
  const inProgress = view.inProgress.filter((c) => !listed.has(c.id));
  const maxOpen = Math.max(1, ...view.projects.map((p) => p.open));
  return (
    <>
      <Header title={longDay(today())} context={`${count(counts.open, "open task", "open tasks")} · ${counts.doneWeek} done in the last 7 days`} />
      <dl className="stats">
        <div className={`stat${counts.overdue ? " stat-danger" : ""}`}>
          <dt>Overdue</dt>
          <dd className="num">{counts.overdue}</dd>
        </div>
        <div className="stat">
          <dt>Due today</dt>
          <dd className="num">{counts.today}</dd>
        </div>
        <div className="stat">
          <dt>Next 7 days</dt>
          <dd className="num">{counts.week}</dd>
        </div>
        <div className="stat">
          <dt>In progress</dt>
          <dd className="num">{counts.inProgress}</dd>
        </div>
      </dl>

      {counts.open === 0 ? (
        <Empty title="No open tasks">Everything is done. Ask in chat to plan what comes next.</Empty>
      ) : (
        <div className="dash">
          <div className="dash-main">
            <Section title="Needs attention" cards={focus} emptyText="Nothing overdue or due today." />
            <Section title="Next 7 days" cards={view.upcoming} emptyText="Nothing due or ending this week." />
            {inProgress.length ? <Section title="Also in progress" cards={inProgress} emptyText="" /> : null}
          </div>
          <div className="dash-side">
            {view.sprint ? (
              <section className="section" aria-label="Current sprint">
                <h2 className="section-title">{view.sprint.name}</h2>
                <p className="hint">
                  {dateRange(view.sprint.start, view.sprint.end)} · {count(view.sprint.stats.daysLeft, "day", "days")} left
                </p>
                {view.sprint.goal ? <p className="side-goal">{view.sprint.goal}</p> : null}
                <div className="sprint-progress">
                  <Progress value={view.sprint.stats.total ? (view.sprint.stats.done / view.sprint.stats.total) * 100 : 0} label="Sprint progress" />
                  <span className="num">
                    {view.sprint.stats.done}/{view.sprint.stats.total}
                  </span>
                </div>
                <Burndown sprint={view.sprint} stats={view.sprint.stats} />
              </section>
            ) : null}
            <section className="section" aria-label="Projects">
              <h2 className="section-title">Projects</h2>
              <ul className="load">
                {view.projects.map((p) => (
                  <li key={p.id} className="load-row">
                    <span className="load-name">
                      <span className="dot" style={{ background: p.color ?? "var(--text-3)" }} aria-hidden="true" />
                      {p.title}
                    </span>
                    <span className="load-bar" aria-hidden="true">
                      <span className="load-open" style={{ width: `${(p.open / maxOpen) * 100}%` }}>
                        <span className="load-overdue" style={{ width: `${p.open ? (p.overdue / p.open) * 100 : 0}%` }} />
                      </span>
                    </span>
                    <span className="load-num num">
                      {p.open}
                      {p.overdue ? <span className="load-od"> · {p.overdue} late</span> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}
    </>
  );
}
