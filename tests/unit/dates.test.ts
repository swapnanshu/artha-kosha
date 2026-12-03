import { describe, expect, test } from "bun:test";
import {
  cardCycleWindow,
  currentCardCycle,
  formatYearMonth,
  istDate,
  parseIstDateTime,
  yearMonthInIst,
} from "../../src/lib/dates";

describe("yearMonthInIst", () => {
  test("an instant just after IST midnight belongs to the new month", () => {
    // Rule: every reporting boundary is Asia/Kolkata, never UTC.
    expect(yearMonthInIst(new Date("2026-11-30T19:00:00Z"))).toBe("2026-12");
    expect(yearMonthInIst(new Date("2026-11-30T18:29:00Z"))).toBe("2026-11");
  });

  test("formatYearMonth names the year", () => {
    expect(formatYearMonth("2026-11")).toMatch(/2026/);
  });
});

describe("parseIstDateTime", () => {
  test("reads wall-clock text as IST and stores the real instant", () => {
    expect(parseIstDateTime("2026-11-23T13:06")?.toISOString()).toBe("2026-11-23T07:36:00.000Z");
    expect(parseIstDateTime("2026-11-23")?.toISOString()).toBe("2026-11-22T18:30:00.000Z");
    expect(parseIstDateTime("not a date")).toBeNull();
  });
});

describe("istDate", () => {
  test("clamps day 31 to the last day of a shorter month", () => {
    expect(istDate(2026, 2, 31).toISOString()).toBe("2026-02-27T18:30:00.000Z");
    expect(istDate(2026, 4, 31).toISOString()).toBe("2026-04-29T18:30:00.000Z");
  });
});

describe("currentCardCycle", () => {
  test("before the statement day the cycle began last month", () => {
    const cycle = currentCardCycle(10, new Date("2026-11-05T10:00:00Z"));
    expect(cycle.start.toISOString()).toBe("2026-10-09T18:30:00.000Z");
    expect(cycle.end.toISOString()).toBe("2026-11-09T18:30:00.000Z");
  });

  test("on the statement day the new cycle has already started", () => {
    const cycle = currentCardCycle(10, new Date("2026-11-10T10:00:00Z"));
    expect(cycle.start.toISOString()).toBe("2026-11-09T18:30:00.000Z");
    expect(cycle.end.toISOString()).toBe("2026-12-09T18:30:00.000Z");
  });
});

describe("cardCycleWindow", () => {
  test("a December window starts in November", () => {
    const window = cardCycleWindow("2026-12", 10);
    expect(window.start.toISOString()).toBe("2026-11-09T18:30:00.000Z");
    expect(window.end.toISOString()).toBe("2026-12-09T18:30:00.000Z");
  });

  test("a January window starts in the previous year", () => {
    const window = cardCycleWindow("2026-01", 10);
    expect(window.start.toISOString()).toBe("2025-12-09T18:30:00.000Z");
  });
});
