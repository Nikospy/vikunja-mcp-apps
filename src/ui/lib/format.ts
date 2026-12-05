/** Dates and numbers in the host's locale and the server's timezone. */

let locale = "en-US";
let timeZone = "UTC";

export function setLocale(l: string, tz?: string) {
  locale = l || "en-US";
  if (tz) timeZone = tz;
}

export function setTimeZone(tz: string) {
  timeZone = tz;
}

export function getTimeZone() {
  return timeZone;
}

/** YYYY-MM-DD of an instant in the active timezone. */
export function dayOf(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function today(): string {
  return dayOf(new Date());
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

const rtf = () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

/** "Today", "Tomorrow", "Mon", "Dec 9", "Dec 9, 2027". */
export function shortDay(day: string): string {
  const t = today();
  const diff = diffDays(t, day);
  if (diff >= -1 && diff <= 1) return capitalize(rtf().format(diff, "day"));
  const date = new Date(`${day}T12:00:00Z`);
  if (diff > 1 && diff < 7) return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(date);
  const sameYear = day.slice(0, 4) === t.slice(0, 4);
  return new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" }).format(date);
}

export function longDay(day: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

export function monthLabel(day: string): string {
  return new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

export function dayNumber(day: string): string {
  return String(Number(day.slice(8, 10)));
}

export function weekdayLetter(day: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
}

export function dateRange(a: string, b: string): string {
  const fmt = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", timeZone: "UTC" });
  return fmt.formatRange(new Date(`${a}T12:00:00Z`), new Date(`${b}T12:00:00Z`));
}

/** "3 tasks" with correct plural forms for the locale. */
export function count(n: number, one: string, other: string): string {
  return `${new Intl.NumberFormat(locale).format(n)} ${new Intl.PluralRules("en").select(n) === "one" ? one : other}`;
}

function capitalize(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export interface DueInfo {
  label: string;
  tone: "danger" | "warning" | "normal" | "muted";
  overdueDays: number;
}

export function dueInfo(due: string | null, done: boolean): DueInfo | null {
  if (!due) return null;
  const day = dayOf(due);
  const diff = diffDays(today(), day);
  if (done) return { label: shortDay(day), tone: "muted", overdueDays: 0 };
  if (diff < 0) return { label: diff === -1 ? "Yesterday" : `${-diff}d overdue`, tone: "danger", overdueDays: -diff };
  if (diff === 0) return { label: "Today", tone: "warning", overdueDays: 0 };
  return { label: shortDay(day), tone: "normal", overdueDays: 0 };
}

export function initials(name: string): string {
  const parts = name.trim().split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}
