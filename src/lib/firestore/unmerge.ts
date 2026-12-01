import "server-only";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase/admin";
import { collections } from "@/lib/firestore/collections";
import { applyStats, categoryKindLookup, contributionOf } from "@/lib/firestore/stats";
import { yearMonthInIst } from "@/lib/dates";
import { merchantTokens, normalizeMerchant } from "@/lib/merchant";
import { dedupeIdsFor } from "@/lib/dedupe";
import type { RawAlert, Txn } from "@/lib/types";

function serverNow(): Timestamp {
  return FieldValue.serverTimestamp() as unknown as Timestamp;
}

/**
 * "Not a duplicate": detach one alert from a merged row into a ledger row of
 * its own. A wrong merge is silent data loss, so the correction has to be as
 * cheap as the mistake — one click, both counters rewritten atomically.
 *
 * The kept row's own contribution does not change (its amount, direction and
 * category stay put), so only the detached row is added to the month counters.
 */
export async function unmergeAlert(txnId: string, alertId: string, actor: string): Promise<string> {
  const kindOf = await categoryKindLookup();
  const db = adminDb();
  const ref = collections.txn().doc(txnId);
  const alertRef = collections.rawAlerts().doc(alertId);
  const newRef = collections.txn().doc();

  return db.runTransaction(async (transaction) => {
    // Two reads, not getAll: the helper is typed to one document shape.
    const txnSnap = await transaction.get(ref);
    const alertSnap = await transaction.get(alertRef);
    const before = txnSnap?.data() as Txn | undefined;
    const alert = alertSnap?.data() as RawAlert | undefined;

    if (!before) throw new Error("That transaction no longer exists.");
    if (before.deletedAt) throw new Error("That transaction is deleted.");
    const alertIds = before.alertIds ?? [];
    if (!alertIds.includes(alertId)) throw new Error("That alert is not part of this row.");
    if (alertIds.length < 2) throw new Error("This row has a single alert, so there is nothing to split off.");
    if (!alert) throw new Error("That alert no longer exists.");

    const occurredAt = alert.receivedAt;
    const amountPaise = alert.candidate?.amountPaise ?? before.amountPaise;
    const direction = alert.candidate?.direction ?? before.direction;
    const last4 = alert.candidate?.last4 ?? null;
    // Only carry the account over when the alert names the same instrument.
    const accountId = last4 && before.last4 === last4 ? before.accountId : null;
    const merchantRaw = alert.candidate?.merchantRaw ?? before.merchantRaw;

    const row: Txn = {
      occurredAt,
      yearMonth: yearMonthInIst(occurredAt.toDate()),
      amountPaise,
      direction,
      categoryId: null,
      accountId,
      merchantRaw,
      merchantNorm: normalizeMerchant(merchantRaw),
      merchantTokens: merchantTokens(merchantRaw),
      paymentMode: before.paymentMode,
      last4,
      referenceId: null,
      isInternalTransfer: false,
      transferGroupId: null,
      isInvestment: false,
      categorySource: "default",
      notes: "Split out of a merged alert",
      splits: [],
      alertIds: [alertId],
      alertCount: 1,
      createdAt: serverNow(),
      updatedAt: serverNow(),
      deletedAt: null,
    };

    const after: Txn = {
      ...before,
      alertIds: alertIds.filter((id) => id !== alertId),
      alertCount: Math.max(1, (before.alertCount ?? 1) - 1),
      updatedAt: serverNow(),
    };

    transaction.set(newRef, row);
    applyStats(transaction, row.yearMonth, contributionOf(row, kindOf), 1);
    transaction.set(ref, after);
    transaction.set(alertRef, { txnId: newRef.id } as unknown as RawAlert, { merge: true });

    // The freed alert can be evaluated again by a later reparse. The detached
    // row owns its own mutex, so a copy of either payment finds a row instead
    // of opening a third one.
    for (const id of dedupeIdsFor(row.amountPaise, row.direction, occurredAt.toDate(), row.merchantNorm, row.last4)) {
      transaction.set(collections.dedupeKeys().doc(id), {
        txnId: newRef.id,
        amountPaise: row.amountPaise,
        direction: row.direction,
        last4: row.last4,
        merchantNorm: row.merchantNorm,
      });
    }

    transaction.set(collections.audit().doc(), {
      actor,
      action: "txn.unmerge",
      txnId,
      before: { alertIds, alertCount: before.alertCount ?? alertIds.length },
      after: { newTxnId: newRef.id, alertId, alertCount: after.alertCount },
      at: serverNow(),
    });

    return newRef.id;
  });
}
