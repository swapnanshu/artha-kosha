import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import type { PaymentMode } from "@/lib/types";
import { normalizeStats, recomputeMonth } from "@/lib/firestore/stats";
import { db, monthCounters, resetAndSeed } from "./harness";

const MONTH = "2026-09";
const ROWS = 1_200;

interface Seed {
  direction: "debit" | "credit";
  categoryId: string;
  paymentMode: PaymentMode;
  amountPaise: number;
}

/** A row factory with one of each kind, so the three counters all get fed. */
function seedAt(index: number): Seed {
  const amountPaise = 1_000 + index;
  const paymentMode = index % 2 === 0 ? "upi" : "credit_card";
  if (index % 10 === 0) return { direction: "credit", categoryId: "salary", paymentMode, amountPaise };
  if (index % 10 === 1) {
    return { direction: "debit", categoryId: "investments", paymentMode, amountPaise };
  }
  if (index % 10 === 2) {
    return { direction: "debit", categoryId: "self-transfer", paymentMode, amountPaise };
  }
  const categoryId = index % 2 === 0 ? "groceries" : "dining";
  return { direction: "debit", categoryId, paymentMode, amountPaise };
}

/** The month's totals worked out by hand, not by the function under test. */
function expectedTotals() {
  const totals = {
    inflowPaise: 0,
    outflowLivingPaise: 0,
    outflowInvestmentPaise: 0,
    txnCount: 0,
    byCategory: {} as Record<string, number>,
    byMode: {} as Record<string, number>,
  };
  const bump = (map: Record<string, number>, key: string, amount: number) => {
    map[key] = (map[key] ?? 0) + amount;
  };

  for (let index = 0; index < ROWS; index += 1) {
    const seed = seedAt(index);
    // Own-account moves are ledger-only: never inflow, outflow, count or mode.
    if (seed.categoryId === "self-transfer") continue;

    totals.txnCount += 1;
    if (seed.direction === "credit") totals.inflowPaise += seed.amountPaise;
    else if (seed.categoryId === "investments") totals.outflowInvestmentPaise += seed.amountPaise;
    else totals.outflowLivingPaise += seed.amountPaise;

    bump(totals.byCategory, seed.categoryId, seed.amountPaise);
    bump(totals.byMode, seed.paymentMode, seed.amountPaise);
  }
  return totals;
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("recomputeMonth", () => {
  test(
    "pages through 1,200 rows and writes the same total an independent sum gives",
    async () => {
      // Three pages of 500, 500 and 200: the shape that defeats a single get().
      for (let start = 0; start < ROWS; start += 400) {
        const batch = db.batch();
        for (let index = start; index < Math.min(start + 400, ROWS); index += 1) {
          const seed = seedAt(index);
          batch.set(collections.txn().doc(`row_${String(index).padStart(5, "0")}`), {
            occurredAt: Timestamp.fromMillis(Date.UTC(2026, 8, 1) + index * 60_000),
            yearMonth: MONTH,
            amountPaise: seed.amountPaise,
            direction: seed.direction,
            categoryId: seed.categoryId,
            accountId: null,
            merchantRaw: null,
            merchantNorm: null,
            merchantTokens: [],
            paymentMode: seed.paymentMode,
            last4: null,
            referenceId: null,
            isInternalTransfer: seed.categoryId === "self-transfer",
            transferGroupId: null,
            isInvestment: seed.categoryId === "investments",
            categorySource: "manual",
            notes: null,
            splits: [],
            alertIds: [],
            alertCount: 0,
            createdAt: Timestamp.now(),
            updatedAt: Timestamp.now(),
            deletedAt: null,
          });
        }
        await batch.commit();
      }

      const expected = expectedTotals();
      const computed = await recomputeMonth(MONTH);

      expect(computed.txnCount).toBe(1_080);
      expect(monthCounters(computed)).toEqual(expected);

      // The written document is the same aggregate, not a truncated one.
      const stored = await collections.statsMonths().doc(MONTH).get();
      expect(monthCounters(normalizeStats(stored.data()))).toEqual(expected);
    },
    120_000,
  );
});
