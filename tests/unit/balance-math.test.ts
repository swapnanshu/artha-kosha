import { describe, expect, test } from "bun:test";
import { balanceFrom, monthDistance, monthsAfter } from "../../src/lib/balance-math";

const account = "hdfc-savings";

function balance(anchorPaise: number, anchorYearMonth: string, byMonth: Record<string, number>) {
  return balanceFrom({
    anchorPaise,
    anchorYearMonth,
    accountId: account,
    byMonth: Object.fromEntries(
      Object.entries(byMonth).map(([month, amount]) => [month, { byAccount: { [account]: amount } }]),
    ),
  });
}

describe("balanceFrom", () => {
  test("no movements returns the anchor", () => {
    expect(balance(50_000_00, "2026-11", {})).toBe(50_000_00);
  });

  test("one credit month adds", () => {
    expect(balance(50_000_00, "2026-11", { "2026-12": 20_000_00 })).toBe(70_000_00);
  });

  test("one debit month subtracts", () => {
    expect(balance(50_000_00, "2026-11", { "2026-12": -20_000_00 })).toBe(30_000_00);
  });

  test("a transfer in and a transfer out are both applied", () => {
    const byMonth = {
      "2026-11": { byAccount: { [account]: -25_000_00, "icici-card": 25_000_00 } },
    };
    expect(balanceFrom({ anchorPaise: 0, anchorYearMonth: "2026-11", byMonth, accountId: account })).toBe(
      -25_000_00,
    );
    expect(
      balanceFrom({ anchorPaise: 0, anchorYearMonth: "2026-11", byMonth, accountId: "icici-card" }),
    ).toBe(25_000_00);
  });

  test("a month with no stats document is zero movement, not a missing balance", () => {
    // December is absent entirely; January alone must still be applied.
    expect(balance(10_000_00, "2026-11", { "2027-01": -1_000_00 })).toBe(9_000_00);
  });

  test("a credit card's negative anchor stays negative", () => {
    expect(balance(-1_240_000, "2026-11", { "2026-11": -60_000 })).toBe(-1_300_000);
  });

  test("the anchor month counts, because the anchor sits at its start", () => {
    // A 1 November anchor plus one November debit is anchor − debit.
    expect(balance(50_000_00, "2026-11", { "2026-11": -2_000_00 })).toBe(48_000_00);
  });

  test("months before the anchor are ignored even if a caller passes them", () => {
    expect(balance(50_000_00, "2026-11", { "2026-10": 99_000_00 })).toBe(50_000_00);
  });

  test("partialPaise stands in for an omitted anchor month", () => {
    expect(
      balanceFrom({
        anchorPaise: 50_000_00,
        anchorYearMonth: "2026-11",
        byMonth: { "2026-12": { byAccount: { [account]: -1_000_00 } } },
        accountId: account,
        partialPaise: -2_000_00,
      }),
    ).toBe(47_000_00);
  });
});

describe("month helpers", () => {
  test("monthsAfter is strictly after the anchor month", () => {
    expect(monthsAfter("2026-11", "2027-02")).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(monthsAfter("2026-11", "2026-11")).toEqual([]);
    expect(monthsAfter("2026-11", "2026-10")).toEqual([]);
  });

  test("monthDistance counts whole months and goes negative", () => {
    expect(monthDistance("2026-11", "2027-02")).toBe(3);
    expect(monthDistance("2026-11", "2026-11")).toBe(0);
    expect(monthDistance("2026-11", "2026-09")).toBe(-2);
  });
});
