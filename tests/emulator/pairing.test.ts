import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { createTxn } from "@/lib/firestore/txnWrite";
import { findPairCandidates, pairTxns, unpairTxns } from "@/lib/firestore/pairing";
import type { Account, AccountKind, Direction, Txn } from "@/lib/types";
import { ACTOR, monthCounters, readMonth, resetAndSeed } from "./harness";

async function seedAccount(id: string, kind: AccountKind, name: string): Promise<void> {
  const now = Timestamp.now();
  const account: Account = {
    name,
    kind,
    institution: null,
    last4: null,
    creditLimitPaise: null,
    statementDay: null,
    paymentDays: null,
    isActive: true,
    openingBalancePaise: null,
    openingBalanceAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await collections.accounts().doc(id).set(account);
}

interface RowInput {
  amountPaise: number;
  direction: Direction;
  accountId: string;
  occurredAt: string;
  merchantRaw?: string;
  categoryId?: string | null;
}

function addRow(input: RowInput): Promise<string> {
  return createTxn(
    {
      amountPaise: input.amountPaise,
      direction: input.direction,
      categoryId: input.categoryId === undefined ? "groceries" : input.categoryId,
      accountId: input.accountId,
      occurredAt: new Date(input.occurredAt),
      paymentMode: "upi",
      merchantRaw: input.merchantRaw ?? null,
      last4: null,
      referenceId: null,
      notes: null,
    },
    ACTOR,
    false,
  );
}

async function readTxn(id: string): Promise<Txn> {
  const snapshot = await collections.txn().doc(id).get();
  return snapshot.data() as Txn;
}

async function pairAuditCount(action: string): Promise<number> {
  const snapshot = await collections.audit().where("action", "==", action).get();
  return snapshot.size;
}

async function pairOfCard(): Promise<{ debitId: string; creditId: string }> {
  await seedAccount("savings", "bank", "HDFC Savings");
  await seedAccount("card", "credit_card", "ICICI Card");
  // Uncategorised on purpose: unpairing returns both legs to Uncategorised, so
  // only a row that started there can prove the counters are restored exactly.
  const debitId = await addRow({
    amountPaise: 200_000,
    direction: "debit",
    accountId: "savings",
    occurredAt: "2026-11-10T10:00:00Z",
    merchantRaw: "ICICI Card bill",
    categoryId: null,
  });
  const creditId = await addRow({
    amountPaise: 200_000,
    direction: "credit",
    accountId: "card",
    occurredAt: "2026-11-11T10:00:00Z",
    merchantRaw: "Payment received",
    categoryId: null,
  });
  return { debitId, creditId };
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("manual pairing", () => {
  test("a card settlement leaves inflow and outflow, keeping the account movement", async () => {
    const { debitId, creditId } = await pairOfCard();
    const before = monthCounters(await readMonth("2026-11"));
    expect(before.inflowPaise).toBe(200_000);
    expect(before.outflowLivingPaise).toBe(200_000);

    const groupId = await pairTxns(debitId, creditId, ACTOR);
    expect(groupId.startsWith("tg_")).toBe(true);

    const [debit, credit] = await Promise.all([readTxn(debitId), readTxn(creditId)]);
    expect(debit.transferGroupId).toBe(groupId);
    expect(credit.transferGroupId).toBe(groupId);
    expect(debit.isInternalTransfer).toBe(true);
    expect(credit.isInternalTransfer).toBe(true);
    // A card on one side makes it a bill settlement, not a plain transfer.
    expect(debit.categoryId).toBe("card-bill");
    expect(credit.categoryId).toBe("card-bill");

    const after = monthCounters(await readMonth("2026-11"));
    expect(after.inflowPaise).toBe(0);
    expect(after.outflowLivingPaise).toBe(0);
    expect(after.txnCount).toBe(0);
    expect(after.byCategory).toEqual({});
    // The money still left one account and cleared the other.
    expect(after.byAccount).toEqual({ savings: -200_000, card: 200_000 });

    expect(await pairAuditCount("txn.pair")).toBe(1);
  });

  test("unpairing restores exactly the month counters", async () => {
    const { debitId, creditId } = await pairOfCard();
    const before = monthCounters(await readMonth("2026-11"));

    await pairTxns(debitId, creditId, ACTOR);
    expect(monthCounters(await readMonth("2026-11")).inflowPaise).toBe(0);

    const ids = await unpairTxns(debitId, ACTOR);
    expect(ids.sort()).toEqual([debitId, creditId].sort());
    expect(monthCounters(await readMonth("2026-11"))).toEqual(before);

    for (const id of ids) {
      const row = await readTxn(id);
      expect(row.isInternalTransfer).toBe(false);
      expect(row.transferGroupId).toBeNull();
      expect(row.categoryId).toBe("uncategorised");
      expect(row.categorySource).toBe("manual");
    }

    expect(await pairAuditCount("txn.unpair")).toBe(1);
  });

  test("a pair across a month boundary moves both months", async () => {
    await seedAccount("savings", "bank", "HDFC Savings");
    await seedAccount("wallet", "wallet", "Paytm Wallet");
    const debitId = await addRow({
      amountPaise: 50_000,
      direction: "debit",
      accountId: "savings",
      occurredAt: "2026-11-30T18:00:00Z",
    });
    const creditId = await addRow({
      amountPaise: 50_000,
      direction: "credit",
      accountId: "wallet",
      occurredAt: "2026-12-02T06:00:00Z",
    });

    await pairTxns(debitId, creditId, ACTOR);

    const november = monthCounters(await readMonth("2026-11"));
    const december = monthCounters(await readMonth("2026-12"));
    expect(november.outflowLivingPaise).toBe(0);
    expect(november.byCategory).toEqual({});
    expect(december.inflowPaise).toBe(0);
    expect(december.byCategory).toEqual({});
    // No card involved: it is a plain self transfer.
    expect((await readTxn(debitId)).categoryId).toBe("self-transfer");
  });

  test("invalid pairs are refused without leaving a write behind", async () => {
    await seedAccount("savings", "bank", "HDFC Savings");
    await seedAccount("card", "credit_card", "ICICI Card");

    const sameAccountDebit = await addRow({
      amountPaise: 10_000,
      direction: "debit",
      accountId: "savings",
      occurredAt: "2026-11-10T10:00:00Z",
    });
    const sameAccountCredit = await addRow({
      amountPaise: 10_000,
      direction: "credit",
      accountId: "savings",
      occurredAt: "2026-11-10T11:00:00Z",
    });
    await expect(pairTxns(sameAccountDebit, sameAccountCredit, ACTOR)).rejects.toThrow(
      /different accounts/,
    );

    const otherDebit = await addRow({
      amountPaise: 10_000,
      direction: "debit",
      accountId: "savings",
      occurredAt: "2026-11-10T10:00:00Z",
    });
    const sameDirection = await addRow({
      amountPaise: 10_000,
      direction: "debit",
      accountId: "card",
      occurredAt: "2026-11-10T10:30:00Z",
    });
    await expect(pairTxns(otherDebit, sameDirection, ACTOR)).rejects.toThrow(/opposite directions/);

    const credit = await addRow({
      amountPaise: 10_000,
      direction: "credit",
      accountId: "card",
      occurredAt: "2026-11-10T10:30:00Z",
    });
    const differentAmount = await addRow({
      amountPaise: 10_001,
      direction: "debit",
      accountId: "savings",
      occurredAt: "2026-11-10T10:00:00Z",
    });
    await expect(pairTxns(otherDebit, differentAmount, ACTOR)).rejects.toThrow(/same amount/);

    const tooLate = await addRow({
      amountPaise: 10_000,
      direction: "credit",
      accountId: "card",
      occurredAt: "2026-11-25T10:00:00Z",
    });
    await expect(pairTxns(otherDebit, tooLate, ACTOR)).rejects.toThrow(/10 days/);

    await pairTxns(otherDebit, credit, ACTOR);
    const third = await addRow({
      amountPaise: 10_000,
      direction: "credit",
      accountId: "card",
      occurredAt: "2026-11-10T10:45:00Z",
    });
    await expect(pairTxns(otherDebit, third, ACTOR)).rejects.toThrow(/already linked/);
    await expect(pairTxns(otherDebit, otherDebit, ACTOR)).rejects.toThrow(/two different rows/);

    expect(await pairAuditCount("txn.pair")).toBe(1);
  });
});

describe("pair candidates", () => {
  test("only the opposite leg of the same amount on another account is offered", async () => {
    await seedAccount("savings", "bank", "HDFC Savings");
    await seedAccount("card", "credit_card", "ICICI Card");

    const debitId = await addRow({
      amountPaise: 75_000,
      direction: "debit",
      accountId: "savings",
      occurredAt: "2026-11-10T10:00:00Z",
    });
    const match = await addRow({
      amountPaise: 75_000,
      direction: "credit",
      accountId: "card",
      occurredAt: "2026-11-12T10:00:00Z",
    });
    await addRow({
      amountPaise: 75_000,
      direction: "credit",
      accountId: "savings",
      occurredAt: "2026-11-12T11:00:00Z",
    });
    await addRow({
      amountPaise: 75_000,
      direction: "debit",
      accountId: "card",
      occurredAt: "2026-11-12T12:00:00Z",
    });

    const txn = { ...(await readTxn(debitId)), id: debitId };
    const candidates = await findPairCandidates(txn, [
      { id: "savings", name: "HDFC Savings" },
      { id: "card", name: "ICICI Card" },
    ]);

    expect(candidates.map((candidate) => candidate.id)).toEqual([match]);
    expect(candidates[0]?.accountName).toBe("ICICI Card");
  });
});
