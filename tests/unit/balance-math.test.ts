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

describe("balanceFrom as arithmetic", () => {
  // A deterministic generator: the same 200 sequences on every machine, so a
  // failure is reproducible instead of a once-in-a-hundred mystery.
  function pick(seed: { value: number }, max: number): number {
    seed.value = (seed.value * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed.value % max;
  }

  test("200 random movement sequences equal the anchor plus their sum", () => {
    const seed = { value: 42 };
    for (let run = 0; run < 200; run += 1) {
      const anchorPaise = pick(seed, 10_000_000) - 5_000_000;
      const months = ["2026-09", "2026-10", "2026-11", "2026-12", "2027-01"];
      const movements = months.map(() => pick(seed, 400_000) - 200_000);
      const byMonth = Object.fromEntries(
        months.map((month, index) => [month, { byAccount: { [account]: movements[index]! } }]),
      );
      const expected = anchorPaise + movements.reduce((sum, amount) => sum + amount, 0);

      expect(balanceFrom({ anchorPaise, anchorYearMonth: months[0]!, byMonth, accountId: account })).toBe(
        expected,
      );
    }
  });

  test("reversing every movement returns the anchor", () => {
    const seed = { value: 7 };
    for (let run = 0; run < 50; run += 1) {
      const anchorPaise = pick(seed, 4_000_000);
      const months = ["2026-11", "2026-12", "2027-01"];
      const movements = months.map(() => pick(seed, 300_000) - 150_000);

      const forward = Object.fromEntries(
        months.map((month, index) => [month, { byAccount: { [account]: movements[index]! } }]),
      );
      const settled = balanceFrom({
        anchorPaise,
        anchorYearMonth: months[0]!,
        byMonth: forward,
        accountId: account,
      });

      // The same rows, undone: the anchor becomes the settled balance and each
      // movement is negated, which must land back on the original anchor.
      const backward = Object.fromEntries(
        months.map((month, index) => [month, { byAccount: { [account]: -movements[index]! } }]),
      );
      expect(
        balanceFrom({
          anchorPaise: settled,
          anchorYearMonth: months[0]!,
          byMonth: backward,
          accountId: account,
        }),
      ).toBe(anchorPaise);
    }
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
