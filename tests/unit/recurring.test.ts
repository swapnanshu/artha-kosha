import { describe, expect, test } from "bun:test";
import type { RecurringDebit } from "../../src/lib/types";
import { matchRecurringDebit, type RecurringRule } from "../../src/lib/ingest/recurring";

const EMI = 5_625_900; // ₹56,259.00, the IDBI home-loan EMI

function rule(patch: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: "idbi-home-loan-emi",
    label: "IDBI Home Loan EMI",
    categoryId: "loan",
    accountId: null,
    direction: "debit",
    amountPaise: EMI,
    tolerancePercent: 25,
    dayOfMonth: 10,
    dayTolerance: 5,
    senderPattern: "cbsalerts.sbi@",
    paymentMode: "auto_debit",
    isActive: true,
    hitCount: 0,
    lastMatchedAt: null,
    createdAt: null,
    updatedAt: null,
    ...patch,
  } as unknown as RecurringDebit & { id: string };
}

const SBI = "CBS Alerts <cbsalerts.sbi@alerts.sbi.bank.in>";
const day10 = new Date("2026-11-10T04:00:00Z"); // 09:30 IST on the 10th

function candidate(amountPaise: number, paymentMode: "auto_debit" | "upi" = "auto_debit") {
  return { amountPaise, direction: "debit" as const, paymentMode, merchantRaw: null };
}

describe("matchRecurringDebit", () => {
  test("an amount inside the tolerance matches", () => {
    expect(matchRecurringDebit(candidate(EMI + 90_000), SBI, day10, [rule()])?.id).toBe(
      "idbi-home-loan-emi",
    );
  });

  test("an amount outside the tolerance does not", () => {
    expect(matchRecurringDebit(candidate(7_500_000), SBI, day10, [rule()])).toBeNull();
  });

  test("a debit outside the day window does not match", () => {
    expect(matchRecurringDebit(candidate(EMI), SBI, new Date("2026-11-20T04:00:00Z"), [rule()])).toBeNull();
  });

  test("a day window wraps across the end of the month", () => {
    const startOfMonth = rule({ dayOfMonth: 1, dayTolerance: 2 });
    expect(
      matchRecurringDebit(candidate(EMI), SBI, new Date("2026-11-30T04:00:00Z"), [startOfMonth]),
    ).not.toBeNull();
    expect(
      matchRecurringDebit(candidate(EMI), SBI, new Date("2026-11-28T04:00:00Z"), [startOfMonth]),
    ).toBeNull();
  });

  test("a different sender, mode or inactive rule is skipped", () => {
    expect(matchRecurringDebit(candidate(EMI), "alerts@hdfcbank.com", day10, [rule()])).toBeNull();
    expect(matchRecurringDebit(candidate(EMI, "upi"), SBI, day10, [rule()])).toBeNull();
    expect(matchRecurringDebit(candidate(EMI), SBI, day10, [rule({ isActive: false })])).toBeNull();
  });

  test("the closest amount wins when two mandates both fit", () => {
    const near = rule({ id: "near", amountPaise: 5_625_900 });
    const far = rule({ id: "far", amountPaise: 5_500_000 });
    // 5,600,000 is 25,900 from `near` and 100,000 from `far`.
    const match = matchRecurringDebit(candidate(5_600_000), SBI, day10, [far, near]);
    expect(match?.id).toBe("near");
  });
});
