/** Sprint burndown: remaining open tasks per day against the ideal line. Data, no decoration. */
import type { SprintInfo, SprintStats } from "../../shared/views";
import { addDays, diffDays, shortDay } from "../lib/format";

export function Burndown({ sprint, stats, width = 280, height = 96 }: { sprint: SprintInfo; stats: SprintStats; width?: number; height?: number }) {
  const days = Math.max(1, diffDays(sprint.start, sprint.end));
  const max = Math.max(1, stats.total);
  const pad = { l: 4, r: 4, t: 8, b: 20 };
  const w = width - pad.l - pad.r;
  const h = height - pad.t - pad.b;
  const x = (day: string) => pad.l + (diffDays(sprint.start, day) / days) * w;
  const y = (v: number) => pad.t + h - (v / max) * h;
  const actual = stats.burndown.map((p) => `${x(p.date).toFixed(1)},${y(p.remaining).toFixed(1)}`).join(" ");
  const last = stats.burndown[stats.burndown.length - 1];
  const remaining = last?.remaining ?? stats.total;
  return (
    <figure className="burndown">
      <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Burndown: ${remaining} of ${stats.total} tasks remaining, ${stats.daysLeft} days left`}>
        <line x1={x(sprint.start)} y1={y(stats.total)} x2={x(sprint.end)} y2={y(0)} className="bd-ideal" />
        <line x1={pad.l} y1={y(0)} x2={width - pad.r} y2={y(0)} className="bd-axis" />
        {stats.burndown.length > 1 ? <polyline points={actual} className="bd-actual" /> : null}
        {last ? <circle cx={x(last.date)} cy={y(last.remaining)} r="3" className="bd-dot" /> : null}
        {last ? (
          <text x={Math.min(x(last.date) + 6, width - 40)} y={Math.max(y(last.remaining) - 6, 12)} className="bd-label">
            {remaining} left
          </text>
        ) : null}
        <text x={pad.l} y={height - 4} className="bd-tick">
          {shortDay(sprint.start)}
        </text>
        <text x={width - pad.r} y={height - 4} className="bd-tick" textAnchor="end">
          {shortDay(addDays(sprint.end, 0))}
        </text>
      </svg>
    </figure>
  );
}
