import { describe, expect, test } from "bun:test";
import {
  daysToDue,
  dueText,
  overdueDays,
  utilisationBand,
  utilisationBasisPoints,
} from "@/lib/card-metrics";
import { istDate } from "@/lib/dates";

/** Noon IST on the given date, so a day boundary can never decide the test. */
function noonIst(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day, 6, 30));
}

describe("utilisation", () => {
  test("a card without a usable limit has no gauge", () => {
    expect(utilisationBasisPoints(50_000_00, null)).toBeNull();
    expect(utilisationBasisPoints(50_000_00, 0)).toBeNull();
    expect(utilisationBasisPoints(50_000_00, -1)).toBeNull();
  });

  test("₹27,500 of ₹1,00,000 is 2,750 basis points", () => {
    expect(utilisationBasisPoints(27_500_00, 1_00_000_00)).toBe(2750);
  });

  test("an over-limit card reports above 10,000 basis points", () => {
    const basisPoints = utilisationBasisPoints(12_000_00, 10_000_00);
    expect(basisPoints).toBe(12000);
    expect(utilisationBand(basisPoints ?? 0)).toBe("destructive");
  });

  test("bands change at 30, 70 and 90 percent", () => {
    expect(utilisationBand(0)).toBe("neutral");
    expect(utilisationBand(2999)).toBe("neutral");
    expect(utilisationBand(3000)).toBe("primary");
    expect(utilisationBand(7000)).toBe("primary");
    expect(utilisationBand(7001)).toBe("warning");
    expect(utilisationBand(8999)).toBe("warning");
    expect(utilisationBand(9000)).toBe("destructive");
  });
});

describe("due countdown", () => {
  test("no due day means no countdown", () => {
    expect(daysToDue(null, noonIst(2026, 12, 4))).toBeNull();
    expect(dueText(null, null)).toBeNull();
  });

  test("the due day itself is 0", () => {
    expect(daysToDue(10, noonIst(2026, 12, 10))).toBe(0);
    expect(dueText(0, null)).toBe("Due today");
  });

  test("the day after rolls to next month's due day", () => {
    expect(daysToDue(10, noonIst(2026, 12, 11))).toBe(30);
    expect(dueText(1, null)).toBe("Due in 1 day");
    expect(dueText(6, null)).toBe("Due in 6 days");
  });

  test("a 31st due day clamps to the month end", () => {
    // 15 Feb 2026 to 28 Feb 2026.
    expect(daysToDue(31, noonIst(2026, 2, 15))).toBe(13);
  });
});

describe("overdue", () => {
  const cycleStart = istDate(2026, 11, 26);

  test("nothing is overdue before the due date", () => {
    expect(overdueDays(10, cycleStart, noonIst(2026, 12, 4))).toBeNull();
    expect(overdueDays(10, cycleStart, noonIst(2026, 12, 10))).toBeNull();
  });

  test("the days after the due date are counted", () => {
    expect(overdueDays(10, cycleStart, noonIst(2026, 12, 12))).toBe(2);
    expect(dueText(30, 2)).toBe("Overdue by 2 days");
    expect(dueText(31, 1)).toBe("Overdue by 1 day");
  });

  test("no due day means no overdue state", () => {
    expect(overdueDays(null, cycleStart, noonIst(2026, 12, 12))).toBeNull();
  });
});
