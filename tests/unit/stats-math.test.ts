import { describe, expect, test } from "bun:test";
import {
  addDelta,
  contributionOf,
  deltaFields,
  emptyDelta,
  isEmptyDelta,
  type StatsCategoryKind,
  type StatsTxn,
} from "../../src/lib/stats-math";

const kinds: Record<string, StatsCategoryKind> = {
  food: "expense",
  dining: "expense",
  salary: "income",
  sip: "investment",
  "card-bill": "transfer",
};

const kindOf = (categoryId: string | null): StatsCategoryKind =>
  categoryId ? (kinds[categoryId] ?? "expense") : "uncategorised";

function txn(patch: Partial<StatsTxn> = {}): StatsTxn {
  return {
    amountPaise: 10_000,
    direction: "debit",
    categoryId: "food",
    paymentMode: "upi",
    splits: [],
    ...patch,
  };
}

describe("contributionOf", () => {
  test("a debit counts as living outflow under its category and mode", () => {
    const delta = contributionOf(txn(), kindOf);
    expect(delta.outflowLivingPaise).toBe(10_000);
    expect(delta.inflowPaise).toBe(0);
    expect(delta.txnCount).toBe(1);
    expect(delta.byCategory).toEqual({ food: 10_000 });
    expect(delta.byMode).toEqual({ upi: 10_000 });
  });

  test("a credit counts as inflow, never as outflow", () => {
    const delta = contributionOf(txn({ direction: "credit", categoryId: "salary" }), kindOf);
    expect(delta.inflowPaise).toBe(10_000);
    expect(delta.outflowLivingPaise).toBe(0);
  });

  test("an investment is outflow but in its own bucket", () => {
    const delta = contributionOf(txn({ categoryId: "sip" }), kindOf);
    expect(delta.outflowInvestmentPaise).toBe(10_000);
    expect(delta.outflowLivingPaise).toBe(0);
  });

  test("a transfer is ledger-only for the month but still moves its account", () => {
    const delta = contributionOf(txn({ categoryId: "card-bill", accountId: "hdfc-savings" }), kindOf);
    expect(delta.inflowPaise).toBe(0);
    expect(delta.outflowLivingPaise).toBe(0);
    expect(delta.outflowInvestmentPaise).toBe(0);
    expect(delta.txnCount).toBe(0);
    expect(delta.byCategory).toEqual({});
    expect(delta.byMode).toEqual({});
    expect(delta.byAccount).toEqual({ "hdfc-savings": -10_000 });
    expect(isEmptyDelta(delta)).toBe(false);
  });

  test("matching split lines drive byCategory", () => {
    const delta = contributionOf(
      txn({
        splits: [
          { amountPaise: 4_000, categoryId: "food" },
          { amountPaise: 6_000, categoryId: "dining" },
        ],
      }),
      kindOf,
    );
    expect(delta.byCategory).toEqual({ food: 4_000, dining: 6_000 });
    expect(delta.outflowLivingPaise).toBe(10_000);
  });

  test("a split that does not add up falls back to the primary category", () => {
    // Rule: byCategory must always sum to the row's amount.
    const delta = contributionOf(
      txn({
        splits: [
          { amountPaise: 4_000, categoryId: "food" },
          { amountPaise: 4_000, categoryId: "dining" },
        ],
      }),
      kindOf,
    );
    expect(delta.byCategory).toEqual({ food: 10_000 });
    const total = Object.values(delta.byCategory).reduce((sum, value) => sum + value, 0);
    expect(total).toBe(10_000);
  });
});

describe("byAccount", () => {
  test("a debit subtracts from its account and a credit adds", () => {
    expect(contributionOf(txn({ accountId: "hdfc-savings" }), kindOf).byAccount).toEqual({
      "hdfc-savings": -10_000,
    });
    expect(
      contributionOf(
        txn({ accountId: "hdfc-savings", direction: "credit", categoryId: "salary" }),
        kindOf,
      ).byAccount,
    ).toEqual({ "hdfc-savings": 10_000 });
  });

  test("a row with no account lands under unassigned", () => {
    expect(contributionOf(txn(), kindOf).byAccount).toEqual({ unassigned: -10_000 });
  });

  test("a transfer moves both of the owner's accounts", () => {
    const out = contributionOf(txn({ categoryId: "card-bill", accountId: "hdfc-savings" }), kindOf);
    const into = contributionOf(
      txn({ categoryId: "card-bill", accountId: "icici-card", direction: "credit" }),
      kindOf,
    );
    expect(out.byAccount).toEqual({ "hdfc-savings": -10_000 });
    expect(into.byAccount).toEqual({ "icici-card": 10_000 });
    expect(out.outflowLivingPaise + into.inflowPaise).toBe(0);
  });

  test("adding then subtracting returns byAccount to zero", () => {
    const delta = contributionOf(txn({ accountId: "hdfc-savings" }), kindOf);
    const running = emptyDelta();
    addDelta(running, delta, 1);
    addDelta(running, delta, -1);
    expect(running.byAccount["hdfc-savings"]).toBe(0);
  });

  test("deltaFields nests byAccount as a map and drops zeros", () => {
    const fields = deltaFields(contributionOf(txn({ accountId: "hdfc-savings" }), kindOf), 1);
    expect(fields.byAccount).toEqual({ "hdfc-savings": -10_000 });
  });
});

describe("addDelta and deltaFields", () => {
  test("adding then subtracting returns every counter to zero", () => {
    const delta = contributionOf(txn(), kindOf);
    const running = emptyDelta();
    addDelta(running, delta, 1);
    addDelta(running, delta, -1);
    expect(running.inflowPaise).toBe(0);
    expect(running.outflowLivingPaise).toBe(0);
    expect(running.txnCount).toBe(0);
    expect(Object.values(running.byCategory)).toEqual([0]);
    expect(Object.values(running.byMode)).toEqual([0]);
  });

  test("deltaFields returns plain signed numbers, not FieldValues", () => {
    const fields = deltaFields(contributionOf(txn(), kindOf), -1);
    expect(fields.outflowLivingPaise).toBe(-10_000);
    expect(fields.byCategory).toEqual({ food: -10_000 });
    expect(typeof fields.txnCount).toBe("number");
  });

  test("an empty delta writes no fields at all", () => {
    expect(deltaFields(emptyDelta(), 1)).toEqual({});
  });
});
