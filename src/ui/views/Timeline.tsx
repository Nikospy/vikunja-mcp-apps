/**
 * Gantt chart. Bars span start → end (a task with only a due date is a milestone).
 * Drag a bar to move it, drag an edge to resize; with the keyboard, focus a bar and use
 * ← → to move, Shift+← → to change the end. Changes are saved per day.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { TaskCard, TimelineView } from "../../shared/views";
import { Row } from "../components/Card";
import { Priority } from "../components/bits";
import { Header, matches } from "../components/Header";
import { addDays, count, dayNumber, dayOf, diffDays, monthLabel, today, weekdayLetter } from "../lib/format";
import { useStore } from "../store";

type Zoom = "day" | "week" | "month";
const DAY_W: Record<Zoom, number> = { day: 40, week: 20, month: 6 };
const ROW_H = 40;
/** Room after the last day for labels of bars and milestones that end there. */
const TAIL = 96;
const HEAD_H = 56;
/** Days added when the user scrolls to either edge: the chart grows as far as they scroll. */
const GROW = 60;
const MAX_BEFORE = 730;

interface Span {
  start: string;
  end: string;
  milestone: boolean;
}

function spanOf(c: TaskCard): Span | null {
  const s = c.start ? dayOf(c.start) : null;
  const e = c.end ? dayOf(c.end) : null;
  const d = c.due ? dayOf(c.due) : null;
  if (s && e) return { start: s, end: e < s ? s : e, milestone: false };
  if (s) return { start: s, end: d && d > s ? d : s, milestone: false };
  if (e) return { start: e, end: e, milestone: false };
  if (d) return { start: d, end: d, milestone: true };
  return null;
}

export function Timeline({ view }: { view: TimelineView }) {
  const store = useStore();
  const { query } = store;
  const taskDays = Math.max(1, diffDays(view.range.start, view.range.end) + 1);
  const scroller = useRef<HTMLDivElement>(null);
  // Pick the closest zoom at which the tasks' range fits the available width.
  const [zoom, setZoom] = useState<Zoom>(() => {
    const avail = Math.max(320, window.innerWidth - 220 - 48);
    return taskDays * DAY_W.day <= avail ? "day" : taskDays * DAY_W.week <= avail * 1.25 ? "week" : "month";
  });
  // Room around the tasks' range, grown by scrolling to an edge.
  const [pad, setPad] = useState({ before: 14, after: 45 });
  const shift = useRef(0);
  const [drafts, setDrafts] = useState<Record<number, Span>>({});
  // Width of the chart area (scroller minus the sticky names column), measured live.
  const [chartW, setChartW] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const nameW = parseFloat(getComputedStyle(el).getPropertyValue("--name-w")) || 220;
      setChartW(el.clientWidth - nameW);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Fixed scale per zoom; the chart always fills the width and scrolls sideways beyond it.
  const dayW = DAY_W[zoom];
  const start = addDays(view.range.start, -pad.before);
  const days = Math.max(diffDays(start, addDays(view.range.end, pad.after)) + 1, chartW > 0 ? Math.ceil((chartW - TAIL) / dayW) + 1 : 0);
  const end = addDays(start, days - 1);
  const width = days * dayW + TAIL;
  const t = today();

  const rows = useMemo(
    () => view.tasks.filter((c) => matches(query, c)).map((c) => ({ card: c, span: drafts[c.id] ?? spanOf(c) })).filter((r): r is { card: TaskCard; span: Span } => r.span !== null),
    [view.tasks, query, drafts],
  );
  const rowIndex = new Map(rows.map((r, i) => [r.card.id, i]));
  const x = (day: string) => diffDays(start, day) * dayW;

  // Days prepended on the left: keep what the user looks at in place.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && shift.current) {
      el.scrollLeft += shift.current;
      shift.current = 0;
    }
  }, [pad.before]);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    if (el.scrollLeft + el.clientWidth > el.scrollWidth - dayW * 10) setPad((p) => ({ ...p, after: p.after + GROW }));
    if (el.scrollLeft < dayW * 3 && pad.before < MAX_BEFORE && !shift.current) {
      shift.current = GROW * dayW;
      setPad((p) => ({ ...p, before: p.before + GROW }));
    }
  };

  // Scroll so today (or the first bar) is in view on first render.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const anchor = t >= start && t <= end ? t : rows[0]?.span.start;
    if (anchor) el.scrollLeft = Math.max(0, x(anchor) - el.clientWidth * 0.3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, view.generatedAt]);

  const months = useMemo(() => {
    const out: { label: string; left: number; width: number }[] = [];
    let d = start;
    while (d <= end) {
      const monthStart = d;
      let next = d;
      while (next <= end && next.slice(0, 7) === monthStart.slice(0, 7)) next = addDays(next, 1);
      out.push({ label: monthLabel(monthStart), left: x(monthStart), width: diffDays(monthStart, next) * dayW });
      d = next;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, end, dayW]);

  const commit = (card: TaskCard, span: Span) => {
    setDrafts((d) => ({ ...d, [card.id]: span }));
    const patch = span.milestone ? { due: span.start } : { start: span.start, end: span.end };
    void store.updateTask(card, patch).finally(() =>
      setDrafts((d) => {
        const { [card.id]: _drop, ...rest } = d;
        return rest;
      }),
    );
  };

  const late = new Set(
    view.dependencies
      .filter((dep) => {
        const a = rows.find((r) => r.card.id === dep.from)?.span;
        const b = rows.find((r) => r.card.id === dep.to)?.span;
        return a && b && b.start <= a.end && !(a.milestone && b.start === a.end);
      })
      .map((dep) => `${dep.from}>${dep.to}`),
  );

  const scheduledOpen = view.tasks.filter((c) => !c.done).length;
  return (
    <>
      <Header title={view.title} context={`${count(view.tasks.length, "scheduled task", "scheduled tasks")} · ${scheduledOpen} open${late.size ? ` · ${count(late.size, "dependency conflict", "dependency conflicts")}` : ""}`}>
        <div className="seg" role="group" aria-label="Zoom">
          {(["day", "week", "month"] as Zoom[]).map((z) => (
            <button key={z} type="button" aria-pressed={zoom === z} onClick={() => setZoom(z)}>
              {z === "day" ? "Days" : z === "week" ? "Weeks" : "Months"}
            </button>
          ))}
        </div>
      </Header>

      {rows.length === 0 ? (
        <p className="hint">{query ? "No matches." : "No task in this scope has dates yet. Set a start, end or due date to place it on the timeline."}</p>
      ) : (
        <div className="gantt" ref={scroller} onScroll={onScroll} style={{ ["--day-w" as string]: `${dayW}px`, ["--row-h" as string]: `${ROW_H}px` }}>
          <div className="gantt-grid" style={{ width: `calc(var(--name-w) + ${width}px)` }}>
            <div className="gantt-corner" style={{ height: HEAD_H }}>
              <span className="eyebrow">Task</span>
            </div>
            <div className="gantt-head" style={{ width, height: HEAD_H }}>
              {view.sprints.map((s) => (
                <span key={s.id} className="gantt-sprint" style={{ left: x(s.start), width: (diffDays(s.start, s.end) + 1) * dayW }} title={`${s.name}: ${s.start} → ${s.end}`}>
                  {s.name}
                </span>
              ))}
              {months.map((m) => (
                <span key={m.left} className="gantt-month" style={{ left: m.left, width: m.width }}>
                  {m.label}
                </span>
              ))}
              {zoom !== "month"
                ? Array.from({ length: days }, (_, i) => addDays(start, i)).map((d) =>
                    zoom === "day" || new Date(`${d}T12:00:00Z`).getUTCDay() === 1 ? (
                      <span key={d} className={`gantt-day${d === t ? " is-today" : ""}`} style={{ left: x(d), width: zoom === "day" ? dayW : dayW * 7 }}>
                        {zoom === "day" ? `${weekdayLetter(d)} ${dayNumber(d)}` : dayNumber(d)}
                      </span>
                    ) : null,
                  )
                : null}
            </div>

            <ul className="gantt-names" aria-label="Tasks">
              {rows.map(({ card }) => (
                <li key={card.id} className={`gantt-name${card.done ? " is-done" : ""}${store.selectedId === card.id ? " is-selected" : ""}`} style={{ height: ROW_H }}>
                  <button type="button" onClick={() => store.select(card.id)}>
                    <Priority value={card.priority} />
                    <span className="gantt-name-text">{card.title}</span>
                  </button>
                </li>
              ))}
            </ul>

            <div className="gantt-body" style={{ width, height: rows.length * ROW_H }}>
              <Weekends start={start} days={days} dayW={dayW} />
              {t >= start && t <= end ? <span className="gantt-today" style={{ left: x(t) + dayW / 2 }} aria-hidden="true" /> : null}
              <svg className="gantt-deps" width={width} height={rows.length * ROW_H} aria-hidden="true">
                {view.dependencies.map((dep) => {
                  const ai = rowIndex.get(dep.from);
                  const bi = rowIndex.get(dep.to);
                  if (ai === undefined || bi === undefined) return null;
                  const a = rows[ai].span;
                  const b = rows[bi].span;
                  const x1 = x(a.end) + dayW;
                  const y1 = ai * ROW_H + ROW_H / 2;
                  const x2 = x(b.start);
                  const y2 = bi * ROW_H + ROW_H / 2;
                  const bend = Math.max(x1 + 8, Math.min(x2 - 8, x1 + 12));
                  const d = x2 >= x1 + 16 ? `M${x1},${y1} H${bend} V${y2} H${x2 - 2}` : `M${x1},${y1} h8 V${(y1 + y2) / 2} H${x2 - 10} V${y2} H${x2 - 2}`;
                  const isLate = late.has(`${dep.from}>${dep.to}`);
                  return <path key={`${dep.from}>${dep.to}`} d={d} className={`dep${isLate ? " dep-late" : ""}`} markerEnd={isLate ? "url(#arrow-late)" : "url(#arrow)"} />;
                })}
                <defs>
                  <marker id="arrow" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,0 L6,3 L0,6 z" className="dep-head" />
                  </marker>
                  <marker id="arrow-late" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6" markerHeight="6" orient="auto">
                    <path d="M0,0 L6,3 L0,6 z" className="dep-head-late" />
                  </marker>
                </defs>
              </svg>
              {rows.map(({ card, span }, i) => (
                <Bar key={card.id} card={card} span={span} top={i * ROW_H} x={x} dayW={dayW} chartW={width} onCommit={commit} />
              ))}
            </div>
          </div>
        </div>
      )}

      {view.unscheduled.length ? (
        <section className="section unscheduled" aria-label="Without dates">
          <h2 className="section-title">
            Without dates <span className="col-count">{view.unscheduled.length}</span>
          </h2>
          <p className="hint">Open a task and set a due date to place it on the timeline.</p>
          <ul className="rows">
            {view.unscheduled.filter((c) => matches(query, c)).map((c) => (
              <Row key={c.id} card={c} />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function Weekends({ start, days, dayW }: { start: string; days: number; dayW: number }) {
  if (dayW < 12) return null;
  const out = [];
  for (let i = 0; i < days; i++) {
    const dow = new Date(`${addDays(start, i)}T12:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) out.push(<span key={i} className="gantt-weekend" style={{ left: i * dayW, width: dayW }} />);
  }
  return <>{out}</>;
}

function Bar({ card, span, top, x, dayW, chartW, onCommit }: { card: TaskCard; span: Span; top: number; x: (d: string) => number; dayW: number; chartW: number; onCommit: (c: TaskCard, s: Span) => void }) {
  const store = useStore();
  const [live, setLive] = useState<Span | null>(null);
  const drag = useRef<{ mode: "move" | "start" | "end"; x0: number; span: Span; moved: boolean } | null>(null);
  const keyTimer = useRef<number | undefined>(undefined);
  const s = live ?? span;
  const left = x(s.start);
  const w = (diffDays(s.start, s.end) + 1) * dayW;
  const selected = store.selectedId === card.id;
  const highlight = store.highlight.has(card.id);

  const onDown = (e: ReactPointerEvent<HTMLElement>, mode: "move" | "start" | "end") => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode: span.milestone ? "move" : mode, x0: e.clientX, span, moved: false };
  };
  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d) return;
    const delta = Math.round((e.clientX - d.x0) / dayW);
    if (delta !== 0) d.moved = true;
    if (d.mode === "move") setLive({ ...d.span, start: addDays(d.span.start, delta), end: addDays(d.span.end, delta) });
    if (d.mode === "start") setLive({ ...d.span, start: minDay(addDays(d.span.start, delta), d.span.end) });
    if (d.mode === "end") setLive({ ...d.span, end: maxDay(addDays(d.span.end, delta), d.span.start) });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      setLive(null);
      store.select(card.id);
      return;
    }
    if (live && (live.start !== span.start || live.end !== span.end)) onCommit(card, live);
    setLive(null);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") return store.select(card.id);
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.key === "ArrowLeft" ? -1 : 1;
    const base = live ?? span;
    const next = e.shiftKey && !base.milestone ? { ...base, end: maxDay(addDays(base.end, step), base.start) } : { ...base, start: addDays(base.start, step), end: addDays(base.end, step) };
    setLive(next);
    window.clearTimeout(keyTimer.current);
    keyTimer.current = window.setTimeout(() => {
      onCommit(card, next);
      setLive(null);
    }, 500);
  };

  const label = `${card.title}: ${span.milestone ? `milestone ${s.start}` : `${s.start} to ${s.end}`}${card.percent ? `, ${card.percent}% done` : ""}. Arrow keys move, Shift+arrows change the end.`;
  if (s.milestone) {
    return (
      <span
        className={`ms${card.done ? " is-done" : ""}${selected ? " is-selected" : ""}${highlight ? " is-highlight" : ""}`}
        style={{ left: left + dayW / 2 - 8, top: top + ROW_H / 2 - 8 }}
        role="button"
        tabIndex={0}
        aria-label={label}
        onPointerDown={(e) => onDown(e, "move")}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onKeyDown={onKey}
      >
        <span className="ms-label">{card.title}</span>
      </span>
    );
  }
  const labelW = card.title.length * 7 + 24;
  const labelInside = w > labelW;
  // A label that would run past the chart's end goes on the bar's left instead.
  const labelLeft = !labelInside && left + w + labelW > chartW && left > labelW;
  return (
    <span
      className={`bar${card.done ? " is-done" : ""}${selected ? " is-selected" : ""}${highlight ? " is-highlight" : ""}`}
      style={{ left, width: w, top: top + 8, height: ROW_H - 16, ["--bar" as string]: card.projectColor ?? "var(--text-3)" }}
      role="button"
      tabIndex={0}
      aria-label={label}
      onPointerDown={(e) => onDown(e, "move")}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onKeyDown={onKey}
    >
      <span className="bar-fill" style={{ width: `${card.done ? 100 : card.percent}%` }} />
      <span className="bar-edge bar-edge-l" onPointerDown={(e) => onDown(e, "start")} onPointerMove={onMove} onPointerUp={onUp} />
      <span className="bar-edge bar-edge-r" onPointerDown={(e) => onDown(e, "end")} onPointerMove={onMove} onPointerUp={onUp} />
      <span className={labelInside ? "bar-label" : "bar-label bar-label-out"} style={labelInside ? undefined : labelLeft ? { right: w + 8 } : { left: w + 8 }}>
        {card.title}
      </span>
    </span>
  );
}

const minDay = (a: string, b: string) => (a < b ? a : b);
const maxDay = (a: string, b: string) => (a > b ? a : b);
