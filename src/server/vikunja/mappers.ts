/**
 * Conversions between the names models and people use and the numbers Vikunja stores.
 */

export const PRIORITY_NAMES = ["unset", "low", "medium", "high", "urgent", "do_now"] as const;
export type PriorityName = (typeof PRIORITY_NAMES)[number];

const PRIORITY_ALIASES: Record<string, number> = {
  unset: 0,
  none: 0,
  low: 1,
  medium: 2,
  normal: 2,
  high: 3,
  urgent: 4,
  do_now: 5,
  "do now": 5,
  donow: 5,
};

/** Name or number → 0-5. Returns undefined for empty or unknown input so callers can skip the field. */
export function priorityToApi(priority: unknown): number | undefined {
  if (priority === undefined || priority === null || priority === "") return undefined;
  if (typeof priority === "number") {
    return Number.isInteger(priority) && priority >= 0 && priority <= 5 ? priority : undefined;
  }
  return PRIORITY_ALIASES[String(priority).toLowerCase()];
}

export function priorityName(priority: unknown): PriorityName {
  return PRIORITY_NAMES[Number(priority) || 0] ?? "unset";
}

const DURATION_UNITS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  mo: 2592000,
  y: 31536000,
};

/** "2w" / "90m" / seconds → seconds. */
export function parseDuration(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value === "number") return value > 0 ? Math.round(value) : undefined;
  const match = String(value).trim().match(/^(\d+)\s*(s|m|h|d|w|mo|y)$/i);
  if (!match) return undefined;
  const unit = DURATION_UNITS[match[2].toLowerCase()];
  return unit ? Number(match[1]) * unit : undefined;
}

export function formatDuration(seconds: number): string {
  if (!seconds) return "";
  for (const [unit, size] of [["w", 604800], ["d", 86400], ["h", 3600], ["m", 60]] as const) {
    if (seconds % size === 0) return `${seconds / size}${unit}`;
  }
  return `${seconds}s`;
}

export const REPEAT_MODES = { default: 0, monthly: 1, from_current_date: 2 } as const;
export type RepeatModeName = keyof typeof REPEAT_MODES;

export function repeatModeToApi(mode: unknown): number | undefined {
  if (mode === undefined || mode === null || mode === "") return undefined;
  if (typeof mode === "number") return mode >= 0 && mode <= 2 ? mode : undefined;
  return REPEAT_MODES[String(mode).toLowerCase() as RepeatModeName];
}

export function repeatModeName(mode: unknown): RepeatModeName {
  return (Object.keys(REPEAT_MODES) as RepeatModeName[]).find((k) => REPEAT_MODES[k] === Number(mode)) ?? "default";
}

/** Vikunja uses 0001-01-01T00:00:00Z for "no date". */
export function isSetDate(value: unknown): value is string {
  return typeof value === "string" && value !== "" && !value.startsWith("0001-01-01");
}

export function dateOrNull(value: unknown): string | null {
  return isSetDate(value) ? value : null;
}

export const RELATION_KINDS = [
  "subtask",
  "parenttask",
  "related",
  "duplicateof",
  "duplicates",
  "blocking",
  "blocked",
  "precedes",
  "follows",
  "copiedfrom",
  "copiedto",
] as const;
export type RelationKind = (typeof RELATION_KINDS)[number];
