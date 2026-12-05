/**
 * Calendar math in a named timezone without a date library.
 * A "day" is a YYYY-MM-DD string in the configured zone.
 */

/** YYYY-MM-DD of an instant in a timezone. */
export function dayIn(timezone: string, date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** Offset of a timezone at an instant, in minutes east of UTC. */
function offsetMinutes(timezone: string, date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** The instant a local day starts in a timezone. */
export function startOfDay(day: string, timezone: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  const guess = new Date(Date.UTC(y, m - 1, d));
  const first = new Date(guess.getTime() - offsetMinutes(timezone, guess) * 60000);
  // Re-check once: DST may change the offset between the guess and the result.
  return new Date(guess.getTime() - offsetMinutes(timezone, first) * 60000);
}

export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

/** Monday of the week containing `day` (ISO weeks). */
export function startOfWeek(day: string): string {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((dow + 6) % 7));
}

export function isDay(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/**
 * Normalizes a date input to RFC3339 for Vikunja.
 * Date-only input becomes the start of that day in the timezone (or its end with `endOfDay`).
 */
export function toApiDate(value: string, timezone: string, endOfDay = false): string {
  if (isDay(value)) {
    const start = startOfDay(value, timezone);
    return (endOfDay ? new Date(startOfDay(addDays(value, 1), timezone).getTime() - 1000) : start).toISOString().replace(/\.\d{3}Z$/, "Z");
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Not a date: "${value}". Use YYYY-MM-DD or RFC3339.`);
  return parsed.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Parses "2w", "10d", "3" (days) into days. */
export function parseDays(value: string | number): number | undefined {
  if (typeof value === "number") return value > 0 ? Math.round(value) : undefined;
  const m = value.trim().match(/^(\d+)\s*(d|w)?$/i);
  if (!m) return undefined;
  return Number(m[1]) * (m[2]?.toLowerCase() === "w" ? 7 : 1);
}
