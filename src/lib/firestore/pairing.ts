import "server-only";
import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp, type DocumentSnapshot } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import { applyStats, categoryKindLookup, contributionOf } from "@/lib/firestore/stats";
import { UNCATEGORISED } from "@/lib/stats-math";
import { auditWrite } from "@/lib/firestore/audit";
import type { Account, Direction, Txn } from "@/lib/types";

/** Same ids ingestion uses; importing the ingest module here would be a cycle. */
export const CARD_BILL_CATEGORY = "card-bill";
export const SELF_TRANSFER_CATEGORY = "self-transfer";

/** How far apart two legs of one settlement may be recorded. */
export const PAIR_WINDOW_DAYS = 10;

const DAY_MS = 24 * 60 * 60 * 1000;

function serverNow(): Timestamp {
  return FieldValue.serverTimestamp() as unknown as Timestamp;
}

export interface PairCandidate {
  id: string;
  merchantRaw: string | null;
  occurredAt: Date;
  amountPaise: number;
  direction: Direction;
  accountId: string;
  accountName: string;
}

function read(snapshot: DocumentSnapshot): (Txn & { id: string }) | null {
  const data = snapshot.data();
  if (!snapshot.exists || !data) return null;
  return { ...(data as Txn), id: snapshot.id };
}

/**
 * A manual pair is the same write ingestion makes, with the owner as the
 * authority: both rows become transfers, which removes them from inflow,
 * outflow and the category breakdown, while `byAccount` keeps moving money
 * between the two accounts as it should.
 *
 * The transaction re-reads both rows so a concurrent edit (or a second click)
 * cannot pair a row twice; the month counters and the audit row land with it.
 */
export async function pairTxns(aId: string, bId: string, actor: string): Promise<string> {
  if (aId === bId) throw new Error("Choose two different rows to link.");

  const db = adminDb();
  const aRef = collections.txn().doc(aId);
  const bRef = collections.txn().doc(bId);

  const [accountsSnap, kindOf] = await Promise.all([collections.accounts().get(), categoryKindLookup()]);
  const accountKinds = new Map<string, Account["kind"]>(
    accountsSnap.docs.map((doc) => [doc.id, (doc.data() as Account).kind]),
  );

  return db.runTransaction(async (transaction) => {
    const [aSnap, bSnap] = await transaction.getAll(aRef, bRef);
    const a = aSnap ? read(aSnap) : null;
    const b = bSnap ? read(bSnap) : null;
    if (!a || !b) throw new Error("One of those rows no longer exists.");

    if (a.deletedAt || b.deletedAt) throw new Error("A deleted row cannot be linked.");
    if (a.transferGroupId || b.transferGroupId) {
      throw new Error("One of those rows is already linked to a transfer.");
    }
    if (a.amountPaise <= 0 || b.amountPaise <= 0) {
      throw new Error("Both rows need an amount above zero.");
    }
    if (a.amountPaise !== b.amountPaise) throw new Error("The two rows must have the same amount.");
    if (a.direction === b.direction) throw new Error("The two rows must move money in opposite directions.");
    if (!a.accountId || !b.accountId) {
      throw new Error("Both rows need an account before they can be linked.");
    }
    if (a.accountId === b.accountId) {
      throw new Error("The two rows must sit on different accounts.");
    }

    const apart = Math.abs(a.occurredAt.toMillis() - b.occurredAt.toMillis());
    if (apart > PAIR_WINDOW_DAYS * DAY_MS) {
      throw new Error(`The two rows must be within ${PAIR_WINDOW_DAYS} days of each other.`);
    }

    const cardInvolved =
      accountKinds.get(a.accountId) === "credit_card" || accountKinds.get(b.accountId) === "credit_card";
    const categoryId = cardInvolved ? CARD_BILL_CATEGORY : SELF_TRANSFER_CATEGORY;
    // A missing system category would write a transfer flag with no transfer
    // category, which the counters would then count as living spend.
    if (kindOf(categoryId) !== "transfer") {
      throw new Error("The transfer categories are missing. Seed the system categories first.");
    }

    const groupId = `tg_${randomUUID()}`;
    const aAfter: Txn = {
      ...a,
      categoryId,
      categorySource: "rule",
      isInternalTransfer: true,
      transferGroupId: groupId,
      updatedAt: serverNow(),
    };
    const bAfter: Txn = {
      ...b,
      categoryId,
      categorySource: "rule",
      isInternalTransfer: true,
      transferGroupId: groupId,
      updatedAt: serverNow(),
    };

    applyStats(transaction, a.yearMonth, contributionOf(a, kindOf), -1);
    applyStats(transaction, aAfter.yearMonth, contributionOf(aAfter, kindOf), 1);
    applyStats(transaction, b.yearMonth, contributionOf(b, kindOf), -1);
    applyStats(transaction, bAfter.yearMonth, contributionOf(bAfter, kindOf), 1);

    transaction.set(aRef, aAfter);
    transaction.set(bRef, bAfter);
    auditWrite(transaction, {
      actor,
      action: "txn.pair",
      txnId: aId,
      before: null,
      after: { groupId, txnIds: [aId, bId], categoryId, amountPaise: a.amountPaise },
    });

    return groupId;
  });
}

/**
 * Breaking a pair returns both rows to Uncategorised. The category is set
 * explicitly rather than restored: the pair overwrote whatever the rows had,
 * and guessing it back would invent a categorisation the owner never made.
 */
export async function unpairTxns(groupIdOrTxnId: string, actor: string): Promise<string[]> {
  const db = adminDb();
  const direct = await collections.txn().doc(groupIdOrTxnId).get();
  const directTxn = direct.exists ? (direct.data() as Txn | undefined) : undefined;
  const groupId = directTxn?.transferGroupId ?? groupIdOrTxnId;

  const legsSnap = await collections.txn().where("transferGroupId", "==", groupId).get();
  const legs = legsSnap.docs
    .map((doc) => read(doc))
    .filter((row): row is Txn & { id: string } => row !== null);
  if (legs.length < 2) throw new Error("That row is not part of a transfer pair.");

  const kindOf = await categoryKindLookup();

  return db.runTransaction(async (transaction) => {
    const refs = legs.map((leg) => collections.txn().doc(leg.id));
    const snaps = await transaction.getAll(...refs);
    const rows = snaps.map((snap) => read(snap));
    if (rows.some((row) => row === null)) throw new Error("One of those rows no longer exists.");

    for (const row of rows as (Txn & { id: string })[]) {
      if (row.transferGroupId !== groupId) {
        throw new Error("That pair changed while it was being unlinked. Reload the page.");
      }
      if (row.deletedAt) throw new Error("A deleted row cannot be unlinked.");

      const after: Txn = {
        ...row,
        categoryId: UNCATEGORISED,
        categorySource: "manual",
        isInternalTransfer: false,
        transferGroupId: null,
        isInvestment: false,
        updatedAt: serverNow(),
      };

      applyStats(transaction, row.yearMonth, contributionOf(row, kindOf), -1);
      applyStats(transaction, after.yearMonth, contributionOf(after, kindOf), 1);
      transaction.set(collections.txn().doc(row.id), after);
    }

    auditWrite(transaction, {
      actor,
      action: "txn.unpair",
      txnId: rows[0]?.id ?? null,
      before: { groupId, categoryId: rows[0]?.categoryId ?? null },
      after: { txnIds: rows.map((row) => row!.id), categoryId: UNCATEGORISED },
    });

    return rows.map((row) => row!.id);
  });
}

/**
 * The candidates the detail page offers: same amount, opposite direction, a
 * different account, inside the window. The `amountPaise + direction +
 * occurredAt` index already serves this shape, so no new index is needed.
 */
export async function findPairCandidates(
  txn: Txn & { id: string },
  accounts: ReadonlyArray<{ id: string; name: string }>,
): Promise<PairCandidate[]> {
  if (txn.deletedAt || txn.transferGroupId || !txn.accountId) return [];

  const start = Timestamp.fromMillis(txn.occurredAt.toMillis() - PAIR_WINDOW_DAYS * DAY_MS);
  const end = Timestamp.fromMillis(txn.occurredAt.toMillis() + PAIR_WINDOW_DAYS * DAY_MS);
  const names = new Map(accounts.map((account) => [account.id, account.name]));

  const snapshot = await collections
    .txn()
    .where("amountPaise", "==", txn.amountPaise)
    .where("direction", "==", txn.direction === "debit" ? "credit" : "debit")
    .where("occurredAt", ">=", start)
    .where("occurredAt", "<=", end)
    .limit(20)
    .get();

  return snapshot.docs
    .map((doc) => read(doc))
    .filter((row): row is Txn & { id: string } => row !== null)
    .filter(
      (row) =>
        !row.deletedAt &&
        !row.transferGroupId &&
        row.accountId !== null &&
        row.accountId !== txn.accountId,
    )
    .slice(0, 5)
    .map((row) => ({
      id: row.id,
      merchantRaw: row.merchantRaw,
      occurredAt: row.occurredAt.toDate(),
      amountPaise: row.amountPaise,
      direction: row.direction,
      accountId: row.accountId as string,
      accountName: names.get(row.accountId as string) ?? row.accountId ?? "Unknown account",
    }));
}

/** The other leg of a pair, for the detail page. */
export async function findPairCounterpart(
  groupId: string,
  selfId: string,
): Promise<(Txn & { id: string }) | null> {
  const snapshot = await collections.txn().where("transferGroupId", "==", groupId).limit(4).get();
  const counterpart = snapshot.docs
    .map((doc) => read(doc))
    .find((row) => row !== null && row.id !== selfId);
  return counterpart ?? null;
}
