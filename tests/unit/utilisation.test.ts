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

describe("due date", () => {
  test("the allowed days are added to the statement date", () => {
    // Legend: statement on the 3rd, 20 days to pay, so the bill is due on the
    // 23rd — never on the 20th, which is what a day-of-month reading gives.
    expect(statementDueDate(20, istDate(2026, 12, 3)).toISOString()).toBe(
      istDate(2026, 12, 23).toISOString(),
    );
    expect(
      statementDueDate(20, istDate(2026, 12, 3)).getTime(),
    ).not.toBe(istDate(2026, 12, 20).getTime());
  });

  test("a window rolls over a month end and a year end", () => {
    expect(statementDueDate(20, istDate(2026, 11, 15)).toISOString()).toBe(
      istDate(2026, 12, 5).toISOString(),
    );
    expect(statementDueDate(20, istDate(2026, 12, 25)).toISOString()).toBe(
      istDate(2027, 1, 14).toISOString(),
    );
    expect(statementDueDate(20, istDate(2026, 1, 25)).toISOString()).toBe(
      istDate(2026, 2, 14).toISOString(),
    );
  });

  test("a zero or fractional window still lands on a real day", () => {
    const statement = istDate(2026, 12, 3);
    expect(statementDueDate(0, statement).getTime()).toBe(istDate(2026, 12, 4).getTime());
    expect(statementDueDate(20.4, statement).getTime()).toBe(
      istDate(2026, 12, 23).getTime(),
    );
  });
});

describe("due countdown", () => {
  test("no payment window means no countdown", () => {
    expect(billDueInDays(null, istDate(2026, 11, 15), noonIst(2026, 12, 4))).toBeNull();
    expect(dueText(null, null)).toBeNull();
  });

  test("the statement's due date itself is 0", () => {
    expect(billDueInDays(20, istDate(2026, 12, 3), noonIst(2026, 12, 23))).toBe(0);
    expect(dueText(0, null)).toBe("Due today");
  });

  test("the Legend bill is due in 19 days on 4 December", () => {
    // Statement 3 Dec + 20 days = 23 Dec. The old day-of-month rule said 20 Dec
    // and reported 16 days, which is the bug this pins.
    expect(billDueInDays(20, istDate(2026, 12, 3), noonIst(2026, 12, 4))).toBe(19);
    expect(dueText(19, null)).toBe("Due in 19 days");
    expect(dueText(1, null)).toBe("Due in 1 day");
  });

  test("two cards sharing a statement day and window differ when the statements do", () => {
    // Same 15-day window, but one statement is a month older.
    expect(billDueInDays(15, istDate(2026, 11, 20), noonIst(2026, 12, 4))).toBe(1);
    expect(billDueInDays(15, istDate(2026, 12, 1), noonIst(2026, 12, 4))).toBe(12);
  });

  test("a passed due date is negative and is not a countdown", () => {
    // Statement 12 Nov + 20 days = 2 Dec.
    expect(billDueInDays(20, istDate(2026, 11, 12), noonIst(2026, 12, 4))).toBe(-2);
    expect(dueText(-2, null)).toBeNull();
  });
});

describe("overdue", () => {
  const cycleStart = istDate(2026, 11, 15);

  test("nothing is overdue before the due date", () => {
    // Statement 15 Nov + 20 days = 5 Dec.
    expect(overdueDays(20, cycleStart, noonIst(2026, 12, 4))).toBeNull();
    expect(overdueDays(20, cycleStart, noonIst(2026, 12, 5))).toBeNull();
  });

  test("the days after the due date are counted", () => {
    expect(overdueDays(20, cycleStart, noonIst(2026, 12, 7))).toBe(2);
    expect(dueText(30, 2)).toBe("Overdue by 2 days · no payment recorded");
    expect(dueText(31, 1)).toBe("Overdue by 1 day · no payment recorded");
  });

  test("no payment window means no overdue state", () => {
    expect(overdueDays(null, cycleStart, noonIst(2026, 12, 12))).toBeNull();
  });
});

describe("a bill is only late when the ledger can see one", () => {
  const cycleStart = istDate(2026, 11, 15);
  const billPaise = 41_200_00;

  test("no recorded spend means nothing was billed, so no warning", () => {
    expect(
      unpaidBillDays({
        paymentDays: 20,
        cycleStart,
        billPaise: 0,
        creditsPaise: 0,
        now: noonIst(2026, 12, 4),
      }),
    ).toBeNull();
  });

  test("the 15 November bill is not late until 5 December", () => {
    expect(
      unpaidBillDays({
        paymentDays: 20,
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
        paymentDays: 20,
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
        paymentDays: 20,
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
        paymentDays: 20,
        cycleStart,
        billPaise,
        creditsPaise: 0,
        now: noonIst(2026, 12, 15),
      }),
    ).toBe(10);
    expect(dueText(21, 10)).toBe("Overdue by 10 days · no payment recorded");
  });
});
