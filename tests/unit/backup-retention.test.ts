import { describe, expect, test } from "bun:test";
import { planRetention, type SnapshotFacts } from "@/lib/backup/retention";

const NOW = new Date("2026-11-10T06:00:00Z");
const MB = 1024 * 1024;

function snap(
  id: string,
  iso: string,
  bytes = 1024,
  status: SnapshotFacts["status"] = "complete",
): SnapshotFacts {
  return { id, createdAt: new Date(iso), status, bytes };
}

describe("backup retention", () => {
  test("keeps the newest seven dailies", () => {
    const daily = Array.from({ length: 8 }, (_, index) =>
      snap(`d${index + 2}`, `2026-11-${String(index + 2).padStart(2, "0")}T06:00:00Z`),
    );

    const plan = planRetention(daily, { now: NOW });

    expect(plan.keep).toHaveLength(7);
    expect(plan.keep[0]).toBe("d9");
    expect(plan.remove).toEqual(["d2"]);
  });

  test("one snapshot per Sunday survives beyond the dailies", () => {
    const sundays = [
      "2026-10-04",
      "2026-10-11",
      "2026-10-18",
      "2026-10-25",
      "2026-11-01",
      "2026-11-08",
    ].map((iso, index) => snap(`s${index}`, `${iso}T06:00:00Z`));

    const plan = planRetention(sundays, { daily: 0, weekly: 4, monthly: 0, now: NOW });

    expect(plan.keep).toEqual(["s5", "s4", "s3", "s2"]);
    expect(plan.remove).toEqual(["s1", "s0"]);
  });

  test("two snapshots on the same Sunday count as one day", () => {
    const snapshots = [
      snap("old", "2026-11-08T02:00:00Z"),
      snap("new", "2026-11-08T09:00:00Z"),
      snap("next", "2026-11-09T06:00:00Z"),
    ];

    const plan = planRetention(snapshots, { daily: 0, weekly: 1, monthly: 0, now: NOW });

    expect(plan.keep).toEqual(["next", "new"]);
    expect(plan.remove).toEqual(["old"]);
  });

  test("one snapshot per first-of-month survives", () => {
    const firsts = ["2026-09-01", "2026-10-01", "2026-11-01"].map((iso, index) =>
      snap(`f${index}`, `${iso}T06:00:00Z`),
    );

    const plan = planRetention(firsts, { daily: 0, weekly: 0, monthly: 2, now: NOW });

    expect(plan.keep).toEqual(["f2", "f1"]);
    expect(plan.remove).toEqual(["f0"]);
  });

  test("the byte cap drops the oldest kept snapshot, never the newest", () => {
    const big = [
      snap("a", "2026-11-08T06:00:00Z", 200 * MB),
      snap("b", "2026-11-09T06:00:00Z", 200 * MB),
      snap("c", "2026-11-10T05:00:00Z", 200 * MB),
    ];

    const plan = planRetention(big, { maxBytes: 500 * MB, now: NOW });

    expect(plan.keep).toEqual(["c", "b"]);
    expect(plan.remove).toEqual(["a"]);
  });

  test("a lone snapshot over the cap still survives", () => {
    const plan = planRetention([snap("only", "2026-11-09T06:00:00Z", 900 * MB)], {
      maxBytes: 400 * MB,
      now: NOW,
    });

    expect(plan.keep).toEqual(["only"]);
    expect(plan.remove).toEqual([]);
  });

  test("an interrupted run is removed once it is a day old, kept while fresh", () => {
    const plan = planRetention(
      [
        snap("stale", "2026-11-08T06:00:00Z", 10, "running"),
        snap("fresh", "2026-11-10T04:00:00Z", 10, "running"),
      ],
      { now: NOW },
    );

    expect(plan.keep).toContain("fresh");
    expect(plan.remove).toEqual(["stale"]);
  });

  test("nothing stored plans nothing to do", () => {
    expect(planRetention([], { now: NOW })).toEqual({ keep: [], remove: [] });
  });
});
