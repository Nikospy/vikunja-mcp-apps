import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, daysBetween, parseDays, startOfWeek, toApiDate } from "../../src/server/domain/dates.js";
import {
  formatSprintDescription,
  isSprintLabel,
  listSprints,
  nextSprintName,
  parseSprint,
  resolveSprint,
  sprintStats,
} from "../../src/server/domain/sprints.js";
import type { TaskCard } from "../../src/shared/views.js";
import type { VLabel } from "../../src/server/vikunja/types.js";

const TZ = "Europe/Warsaw";
const label = (id: number, title: string, description: string): VLabel => ({ id, title, description, hex_color: "1e88e5" }) as VLabel;

describe("dates", () => {
  it("does calendar math on YYYY-MM-DD across month and year ends", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(daysBetween("2026-12-28", "2027-01-04")).toBe(7);
    expect(startOfWeek("2026-12-06")).toBe("2026-11-30"); // Sunday → Monday before
    expect(startOfWeek("2026-11-30")).toBe("2026-11-30");
  });

  it("turns a local day into the right instant, also across DST", () => {
    expect(toApiDate("2026-12-05", TZ)).toBe("2026-12-04T23:00:00Z"); // CET
    expect(toApiDate("2026-07-05", TZ)).toBe("2026-07-04T22:00:00Z"); // CEST
    expect(toApiDate("2026-12-05", TZ, true)).toBe("2026-12-05T22:59:59Z");
    // 2027-03-28 is the spring-forward day in Europe: it starts at UTC+1, ends at UTC+2.
    expect(toApiDate("2027-03-28", TZ)).toBe("2027-03-27T23:00:00Z");
    expect(toApiDate("2027-03-28", TZ, true)).toBe("2027-03-28T21:59:59Z");
    expect(toApiDate("2026-12-05T10:00:00+01:00", TZ)).toBe("2026-12-05T09:00:00Z");
    expect(() => toApiDate("next friday", TZ)).toThrow(/Not a date/);
  });

  it("parses sprint lengths", () => {
    expect(parseDays("2w")).toBe(14);
    expect(parseDays("10d")).toBe(10);
    expect(parseDays("3")).toBe(3);
    expect(parseDays(0)).toBeUndefined();
    expect(parseDays("two weeks")).toBeUndefined();
  });
});

describe("sprints", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  const labels = [
    label(1, "Sprint 11", "Sprint 2026-11-16 → 2026-11-29 · State: closed · Goal: Auth"),
    label(2, "Sprint 12", "<p>Sprint 2026-11-30 → 2026-12-13 · Goal: Onboarding &amp; flow</p>"),
    label(3, "Sprint 13", "Sprint 2026-12-14 -> 2026-12-27"),
    label(4, "frontend", "Work on the web UI"),
  ];

  it("round-trips the marker and ignores ordinary labels", () => {
    const desc = formatSprintDescription({ start: "2026-12-14", end: "2026-12-27", state: "closed", goal: " Ship\n it " });
    expect(desc).toBe("Sprint 2026-12-14 → 2026-12-27 · State: closed · Goal: Ship it");
    const parsed = parseSprint(label(9, "X", desc), "2026-12-20")!;
    expect(parsed).toMatchObject({ start: "2026-12-14", end: "2026-12-27", state: "closed", goal: "Ship it", color: "#1e88e5" });
    expect(isSprintLabel(labels[3])).toBe(false);
    expect(isSprintLabel(labels[1])).toBe(true); // HTML from Vikunja's markdown output
  });

  it("derives state from dates and resolves references", () => {
    const sprints = listSprints(labels, TZ);
    expect(sprints.map((s) => `${s.name}:${s.state}`)).toEqual(["Sprint 11:closed", "Sprint 12:active", "Sprint 13:planned"]);
    expect(sprints[1].goal).toBe("Onboarding & flow");
    expect(resolveSprint(sprints, "current", TZ)?.name).toBe("Sprint 12");
    expect(resolveSprint(sprints, undefined, TZ)?.name).toBe("Sprint 12");
    expect(resolveSprint(sprints, "next", TZ)?.name).toBe("Sprint 13");
    expect(resolveSprint(sprints, "previous", TZ)?.name).toBe("Sprint 11");
    expect(resolveSprint(sprints, 3, TZ)?.name).toBe("Sprint 13");
    expect(resolveSprint(sprints, "sprint 11", TZ)?.id).toBe(1);
    expect(resolveSprint(sprints, "nope", TZ)).toBeUndefined();
    expect(nextSprintName(sprints)).toBe("Sprint 14");
    expect(nextSprintName([])).toBe("Sprint 1");
  });

  it("falls back to the next planned sprint when none is active", () => {
    const sprints = listSprints([labels[0], labels[2]], TZ);
    expect(resolveSprint(sprints, "current", TZ)?.name).toBe("Sprint 13");
  });

  it("computes burndown from completion times in the timezone", () => {
    const sprint = listSprints(labels, TZ)[1];
    const card = (id: number, doneAt: string | null) => ({ id, done: doneAt !== null, doneAt }) as TaskCard;
    // 2026-12-01T23:30Z is already Dec 2 in Warsaw.
    const stats = sprintStats(sprint, [card(1, "2026-12-01T10:00:00Z"), card(2, "2026-12-01T23:30:00Z"), card(3, null), card(4, null)], TZ);
    expect(stats.total).toBe(4);
    expect(stats.done).toBe(2);
    expect(stats.daysLeft).toBe(8);
    expect(stats.burndown.map((p) => p.remaining)).toEqual([4, 3, 2, 2, 2, 2]); // Nov 30 … Dec 5
    expect(stats.burndown[0].ideal).toBe(4);
    expect(stats.burndown.at(-1)!.date).toBe("2026-12-05");
  });
});
