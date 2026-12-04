"use server";

import { revalidatePath } from "next/cache";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { applyStats, categoryKindLookup, contributionOf } from "@/lib/firestore/stats";
import { CARD_BILL_CATEGORY, cycleKeyForPayment, isCardBillChannel } from "@/lib/card-payments";
import type { Account, CardPayment, Txn } from "@/lib/types";

function serverNow(): Timestamp {
  return FieldValue.serverTimestamp() as unknown as Timestamp;
}

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Record that a bank debit settled a card's statement.
 *
 * The money is moved out of living spend at the same moment: a card bill paid
 * through an aggregator is a transfer between the owner's own accounts, and
 * leaving it in the month's outflow counted the same rupees twice. The row's
 * previous classification is kept on the link so clearing it later can put the
 * row back exactly as it was.
 */
export async function assignCardPaymentAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const txnId = field(formData, "txnId");
  const accountId = field(formData, "accountId");
  if (!txnId || !accountId) return;

  const cardSnap = await collections.accounts().doc(accountId).get();
  const card = cardSnap.exists ? (cardSnap.data() as Account) : null;
  if (!card || card.kind !== "credit_card" || !card.statementDay) return;

  const txnRef = collections.txn().doc(txnId);
  const txnSnap = await txnRef.get();
  const txn = txnSnap.exists ? (txnSnap.data() as Txn) : null;
  if (!txn || txn.deletedAt) return;
  if (txn.direction !== "debit" || !txn.accountId || txn.accountId === accountId) return;
  if (!isCardBillChannel(txn.merchantRaw)) return;

  const kindOf = await categoryKindLookup();
  // Without the structural category the row would keep counting as spend while
  // claiming to be a transfer; refuse instead of writing an inconsistent pair.
  if (kindOf(CARD_BILL_CATEGORY) !== "transfer") return;

  const { key } = cycleKeyForPayment(card.statementDay, txn.occurredAt.toDate());
  const linkRef = collections.cardPayments().doc(`${accountId}_${key}`);

  await adminDb().runTransaction(async (transaction) => {
    // Two reads rather than one getAll: the two documents have different
    // types, and the batch helper can only name one of them.
    const linkSnap = await transaction.get(linkRef);
    // One payment per statement: a second assignment is a no-op, never a
    // second amount against the same bill.
    if (linkSnap.exists) return;

    const txnDoc = await transaction.get(txnRef);
    const before = txnDoc.data();
    if (!txnDoc.exists || !before) return;
    if (before.deletedAt || before.direction !== "debit") return;

    const after: Txn = {
      ...before,
      categoryId: CARD_BILL_CATEGORY,
      categorySource: "manual",
      isInternalTransfer: true,
      updatedAt: serverNow(),
    };

    applyStats(transaction, before.yearMonth, contributionOf(before, kindOf), -1);
    applyStats(transaction, after.yearMonth, contributionOf(after, kindOf), 1);
    transaction.set(txnRef, after);
    transaction.set(linkRef, {
      accountId,
      cycleStart: key,
      amountPaise: before.amountPaise,
      paidOn: before.occurredAt,
      paymentTxnId: txnId,
      previous: {
        categoryId: before.categoryId ?? null,
        categorySource: before.categorySource ?? "default",
      },
      source: "assigned",
      createdAt: serverNow(),
      updatedAt: serverNow(),
    } as unknown as CardPayment);

    auditWrite(transaction, {
      actor: session.email,
      action: "card_payment.assign",
      txnId,
      before: { categoryId: before.categoryId, isInternalTransfer: before.isInternalTransfer },
      after: { accountId, cycleStart: key, amountPaise: before.amountPaise },
    });
  });

  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  revalidatePath("/ledger");
}

/** Undo an assignment: the link goes and the row returns to what it was. */
export async function clearCardPaymentAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const accountId = field(formData, "accountId");
  const cycleStart = field(formData, "cycleStart");
  if (!accountId || !cycleStart) return;

  const kindOf = await categoryKindLookup();

  await adminDb().runTransaction(async (transaction) => {
    const linkRef = collections.cardPayments().doc(`${accountId}_${cycleStart}`);
    const linkSnap = await transaction.get(linkRef);
    if (!linkSnap.exists) return;
    const link = linkSnap.data() as CardPayment;

    const txnId = link.paymentTxnId;
    const txnRef = txnId ? collections.txn().doc(txnId) : null;
    const txnDoc = txnRef ? await transaction.get(txnRef) : null;

    if (txnRef && txnDoc?.exists) {
      const before = txnDoc.data() as Txn;
      // Only undo the reclassification this link made. If the row has been
      // edited since, it is left alone and only the link is removed.
      if (!before.deletedAt && before.categoryId === CARD_BILL_CATEGORY && before.isInternalTransfer) {
        const after: Txn = {
          ...before,
          categoryId: link.previous?.categoryId ?? null,
          categorySource: link.previous?.categorySource ?? "default",
          isInternalTransfer: false,
          updatedAt: serverNow(),
        };
        applyStats(transaction, before.yearMonth, contributionOf(before, kindOf), -1);
        applyStats(transaction, after.yearMonth, contributionOf(after, kindOf), 1);
        transaction.set(txnRef, after);
      }
    }

    transaction.delete(linkRef);
    auditWrite(transaction, {
      actor: session.email,
      action: "card_payment.clear",
      txnId,
      before: { accountId, cycleStart, amountPaise: link.amountPaise },
      after: null,
    });
  });

  revalidatePath("/accounts");
  revalidatePath("/dashboard");
  revalidatePath("/ledger");
}
