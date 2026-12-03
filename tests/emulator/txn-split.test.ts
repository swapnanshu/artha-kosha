import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import {
  clearSplits,
  createTxn,
  getTxn,
  setSplits,
  softDeleteTxn,
  updateTxn,
  type TxnPatch,
} from "@/lib/firestore/txnWrite";
import type { TxnInput } from "@/lib/schemas";
import { ACTOR, auditActions, monthCounters, readMonth, resetAndSeed } from "./harness";

const MONTH = "2026-11";
const OCCURRED = new Date("2026-11-10T06:00:00Z");

function input(patch: Partial<TxnInput> = {}): TxnInput {
  return {
    amountPaise: 1_00_000,
    direction: "debit",
    categoryId: "groceries",
    accountId: null,
    occurredAt: OCCURRED,
    paymentMode: "upi",
    merchantRaw: "Test Merchant",
    last4: null,
    referenceId: null,
    notes: null,
    ...patch,
  };
}

function patch(amountPaise: number): TxnPatch {
  return {
    amountPaise,
    direction: "debit",
    categoryId: "groceries",
    accountId: null,
    occurredAt: OCCURRED,
    paymentMode: "upi",
    merchantRaw: "Test Merchant",
    last4: null,
    referenceId: null,
    notes: null,
  };
}

async function auditCount(action: string): Promise<number> {
  const actions = await auditActions();
  return actions.filter((name) => name === action).length;
}

beforeEach(async () => {
  await resetAndSeed();
}, 30_000);

describe("splitting a live row", () => {
  test("a split that changes the amount is refused and nothing moves", async () => {
    const id = await createTxn(input(), ACTOR, false);
    const beforeSplit = monthCounters(await readMonth(MONTH));

    await setSplits(
      id,
      [
        { amountPaise: 40_000, categoryId: "groceries", notes: null },
        { amountPaise: 60_000, categoryId: "dining", notes: null },
      ],
      ACTOR,
    );
    const afterSplit = monthCounters(await readMonth(MONTH));
    expect(afterSplit.byCategory).toEqual({ groceries: 40_000, dining: 60_000 });
    expect(afterSplit.outflowLivingPaise).toBe(beforeSplit.outflowLivingPaise);

    // B-01: a split defines the breakdown, so the amount may not move under it.
    let threw = false;
    try {
      await updateTxn(id, patch(1_10_000), ACTOR, false);
    } catch (error) {
      threw = true;
      expect((error as Error).message).toBe("Remove the split before changing the amount.");
    }
    expect(threw).toBe(true);

    const row = await getTxn(id);
    expect(row?.amountPaise).toBe(1_00_000);
    expect(row?.splits).toHaveLength(2);
    expect(monthCounters(await readMonth(MONTH))).toEqual(afterSplit);
    expect(await auditCount("txn.update")).toBe(0);
  }, 30_000);

  test("unsplit returns the month to its pre-split counters, in order, with audit", async () => {
    const id = await createTxn(input(), ACTOR, false);
    const beforeSplit = monthCounters(await readMonth(MONTH));

    await setSplits(
      id,
      [
        { amountPaise: 40_000, categoryId: "groceries", notes: null },
        { amountPaise: 60_000, categoryId: "dining", notes: null },
      ],
      ACTOR,
    );
    await clearSplits(id, ACTOR);

    expect(monthCounters(await readMonth(MONTH))).toEqual(beforeSplit);

    const row = await getTxn(id);
    expect(row?.splits).toEqual([]);
    expect(row?.amountPaise).toBe(1_00_000);

    const actions = await auditActions();
    const splitAt = actions.indexOf("txn.split");
    const unsplitAt = actions.indexOf("txn.unsplit");
    expect(splitAt).toBeGreaterThanOrEqual(0);
    expect(unsplitAt).toBeGreaterThan(splitAt);
  }, 30_000);

  test("a deleted row cannot be unsplit", async () => {
    const id = await createTxn(input(), ACTOR, false);
    await setSplits(
      id,
      [
        { amountPaise: 40_000, categoryId: "groceries", notes: null },
        { amountPaise: 60_000, categoryId: "dining", notes: null },
      ],
      ACTOR,
    );
    await softDeleteTxn(id, ACTOR);
    const unsplitsBefore = await auditCount("txn.unsplit");

    let threw = false;
    try {
      await clearSplits(id, ACTOR);
    } catch (error) {
      threw = true;
      expect((error as Error).message).toBe("That transaction is deleted.");
    }
    expect(threw).toBe(true);

    expect(await auditCount("txn.unsplit")).toBe(unsplitsBefore);
    const snapshot = await collections.txn().doc(id).get();
    expect(snapshot.data()?.deletedAt).not.toBeNull();
    expect(snapshot.data()?.splits).toHaveLength(2);
  }, 30_000);

  test("a split must add up to the amount", async () => {
    const id = await createTxn(input(), ACTOR, false);

    let threw = false;
    try {
      await setSplits(
        id,
        [
          { amountPaise: 40_000, categoryId: "groceries", notes: null },
          { amountPaise: 40_000, categoryId: "dining", notes: null },
        ],
        ACTOR,
      );
    } catch (error) {
      threw = true;
      expect((error as Error).message).toBe(
        "The split lines must add up to exactly the transaction amount.",
      );
    }
    expect(threw).toBe(true);

    expect(await auditCount("txn.split")).toBe(0);
    expect((await getTxn(id))?.splits).toEqual([]);
  }, 30_000);
});

describe("an ordinary unsplit row", () => {
  test("clearing splits on a row with none is a no-op, not an audit row", async () => {
    const id = await createTxn(input(), ACTOR, false);
    const before = monthCounters(await readMonth(MONTH));

    await clearSplits(id, ACTOR);

    expect(monthCounters(await readMonth(MONTH))).toEqual(before);
    expect(await auditCount("txn.unsplit")).toBe(0);
  }, 30_000);
});
