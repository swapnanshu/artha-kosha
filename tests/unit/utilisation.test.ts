import { describe, expect, test } from "bun:test";
import {
  billDueInDays,
  dueText,
  overdueDays,
  statementDueDate,
  unpaidBillDays,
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
    expect(billDueInDays(null, istDate(2026, 11, 15), noonIst(2026, 12, 4))).toBeNull();
    expect(dueText(null, null)).toBeNull();
  });

  test("the statement's due date itself is 0", () => {
    expect(billDueInDays(20, istDate(2026, 11, 15), noonIst(2026, 12, 20))).toBe(0);
    expect(dueText(0, null)).toBe("Due today");
  });

  test("the countdown runs to the due date the statement was raised with", () => {
    // HDFC: statement 15 Nov, due day 20 is only five days later, so the bill
    // is due 20 Dec. On 4 Dec that is 16 days away, not the next 20th of any
    // calendar month.
    expect(billDueInDays(20, istDate(2026, 11, 15), noonIst(2026, 12, 4))).toBe(16);
    expect(dueText(16, null)).toBe("Due in 16 days");
    expect(dueText(1, null)).toBe("Due in 1 day");
  });

  test("two cards sharing a due day differ when their statements do", () => {
    // Both are due on the 5th, but the bill raised on 20 Nov is due 5 Dec and
    // the one raised on 1 Dec is not due until 5 Jan.
    expect(billDueInDays(5, istDate(2026, 11, 20), noonIst(2026, 12, 4))).toBe(1);
    expect(billDueInDays(5, istDate(2026, 12, 1), noonIst(2026, 12, 4))).toBe(32);
  });

  test("a passed due date is negative and is not a countdown", () => {
    // ICICI: statement 12 Nov with a due day of 2 is due 2 Dec.
    expect(billDueInDays(2, istDate(2026, 11, 12), noonIst(2026, 12, 4))).toBe(-2);
    expect(dueText(-2, null)).toBeNull();
  });

  test("a 31st due day clamps to the month end", () => {
    // Statement 1 Feb 2026, due day 31: 28 Feb 2026 is 13 days after 15 Feb.
    expect(billDueInDays(31, istDate(2026, 2, 1), noonIst(2026, 2, 15))).toBe(13);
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
    expect(dueText(30, 2)).toBe("Overdue by 2 days · no payment recorded");
    expect(dueText(31, 1)).toBe("Overdue by 1 day · no payment recorded");
  });

  test("no due day means no overdue state", () => {
    expect(overdueDays(null, cycleStart, noonIst(2026, 12, 12))).toBeNull();
  });
});

describe("statement due date", () => {
  test("a due day a few days after the statement belongs to next month", () => {
    // HDFC: statement 15 Nov with a due day of 20 is due 20 Dec, not 20 Nov.
    expect(statementDueDate(20, istDate(2026, 11, 15)).toISOString()).toBe(
      istDate(2026, 12, 20).toISOString(),
    );
  });

  test("a normal grace period stays in the statement's month", () => {
    expect(statementDueDate(20, istDate(2026, 12, 3)).toISOString()).toBe(
      istDate(2026, 12, 20).toISOString(),
    );
    expect(statementDueDate(2, istDate(2026, 11, 12)).toISOString()).toBe(
      istDate(2026, 12, 2).toISOString(),
    );
    expect(statementDueDate(10, istDate(2026, 11, 26)).toISOString()).toBe(
      istDate(2026, 12, 10).toISOString(),
    );
  });

  test("a December statement rolls into the next year", () => {
    expect(statementDueDate(20, istDate(2026, 12, 15)).toISOString()).toBe(
      istDate(2027, 1, 20).toISOString(),
    );
  });
});

describe("a bill is only late when the ledger can see one", () => {
  const cycleStart = istDate(2026, 11, 15);
  const billPaise = 41_200_00;

  test("no recorded spend means nothing was billed, so no warning", () => {
    expect(
      unpaidBillDays({
        dueDay: 20,
        cycleStart,
        billPaise: 0,
        creditsPaise: 0,
        now: noonIst(2026, 12, 4),
      }),
    ).toBeNull();
  });

  test("the HDFC bill is not late until 20 December", () => {
    expect(
      unpaidBillDays({
        dueDay: 20,
        cycleStart,
        billPaise,
        creditsPaise: 0,
        now: noonIst(2026, 12, 4),
      }),
    ).toBeNull();
  });

  test("a payment recorded in the cycle settles the bill", () => {
    expect(
      unpaidBillDays({
        dueDay: 20,
        cycleStart,
        billPaise,
        creditsPaise: billPaise,
        now: noonIst(2026, 12, 28),
      }),
    ).toBeNull();
  });

  test("half the bill paid is a minimum-due payment, not a missed bill", () => {
    expect(
      unpaidBillDays({
        dueDay: 20,
        cycleStart,
        billPaise,
        creditsPaise: billPaise / 2,
        now: noonIst(2026, 12, 28),
      }),
    ).toBeNull();
  });

  test("an unpaid bill after its due date is counted", () => {
    expect(
      unpaidBillDays({
        dueDay: 20,
        cycleStart,
        billPaise,
        creditsPaise: 0,
        now: noonIst(2026, 12, 30),
      }),
    ).toBe(10);
    expect(dueText(21, 10)).toBe("Overdue by 10 days · no payment recorded");
  });
});
