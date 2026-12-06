"use server";

import { revalidatePath } from "next/cache";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { createBackup } from "@/lib/backup/writer";
import { pruneBackups } from "@/lib/backup/prune";
import { disconnectGmail, syncAllSources } from "@/lib/ingest/gmail";
import { senderKey } from "@/lib/ingest/recurring";
import type { FormState } from "@/lib/form-state";
import type { RawAlert } from "@/lib/types";

/** The two statuses the review queue shows; ignored and manual are decisions. */
const PENDING = ["parsed_incomplete", "unparsed"];

export async function syncNowAction(previous: FormState): Promise<FormState> {
  void previous;
  await requireOwner();

  try {
    const results = await syncAllSources();
    revalidatePath("/sources");
    revalidatePath("/ledger");
    revalidatePath("/dashboard");

    if (results.length === 0) {
      return { status: "ok", message: "No active Gmail inboxes to sync yet." };
    }

    const created = results.reduce((total, result) => total + result.created, 0);
    const merged = results.reduce((total, result) => total + result.merged, 0);
    const review = results.reduce((total, result) => total + result.review, 0);
    const errors = results.filter((result) => result.error);

    const summary = `${created} new, ${merged} merged, ${review} need review.`;
    if (errors.length > 0) {
      return { status: "error", message: `${summary} ${errors[0]?.error ?? ""}`.trim() };
    }
    return { status: "ok", message: summary };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : "Sync failed.",
    };
  }
}

/**
 * The same snapshot the 08:00 cron writes, on demand. Used by the stale-backup
 * warning: the owner can fix a missed night in one click.
 */
export async function createBackupAction(): Promise<void> {
  await requireOwner();
  try {
    await createBackup({ kind: "manual" });
    await pruneBackups();
  } catch (error) {
    console.error("[backup] manual run failed", error);
  }
  revalidatePath("/sources");
}

export async function disconnectSourceAction(formData: FormData): Promise<void> {
  await requireOwner();
  const id = formData.get("id");
  if (typeof id !== "string" || !id.startsWith("gmail-")) return;

  await disconnectGmail(id);
  revalidatePath("/sources");
}

/**
 * Dismiss is one click and one message. The row leaves the queue and the true
 * total drops by one, because the count is a server aggregation and not the
 * length of the page that happened to be loaded.
 */
export async function dismissAlertAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = formData.get("id");
  if (typeof id !== "string" || id.length === 0) return;

  const ref = collections.rawAlerts().doc(id);
  const snapshot = await ref.get();
  const alert = snapshot.exists ? (snapshot.data() as RawAlert) : null;

  const batch = adminDb().batch();
  batch.set(
    ref,
    { parseStatus: "ignored", reviewedAt: Timestamp.now() } as unknown as RawAlert,
    { merge: true },
  );
  // Never the body: the sender and a short subject are enough to explain it.
  auditWrite(batch, {
    actor: session.email,
    action: "alert.dismiss",
    before: alert ? { parseStatus: alert.parseStatus } : null,
    after: {
      id,
      from: alert?.from ?? null,
      subject: alert?.subject ? alert.subject.slice(0, 80) : null,
    },
  });
  await batch.commit();

  revalidatePath("/sources");
  revalidatePath("/ledger");
}

/**
 * One click removes every pending message from this sender, not just the row
 * under the cursor: 279 Amazon Pay receipts are one decision, not 279.
 */
export async function ignoreSenderAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = formData.get("id");
  if (typeof id !== "string" || id.length === 0) return;

  const snapshot = await collections.rawAlerts().doc(id).get();
  const alert = snapshot.data() as RawAlert | undefined;
  if (!alert?.from) return;

  const key = senderKey(alert.from);
  if (!key) return;

  const now = Timestamp.now();
  await collections
    .ignoredSenders()
    .doc(key)
    .set(
      {
        sender: key,
        label: alert.from,
        hitCount: FieldValue.increment(1),
        createdAt: now,
        lastUsedAt: now,
      },
      { merge: true },
    );

  // The exact From header is the grouping key: a domain-wide rule would also
  // swallow real alerts from the same bank.
  const pending = await collections.rawAlerts().where("from", "==", alert.from).limit(500).get();
  const targets = pending.docs.filter((doc) => PENDING.includes((doc.data() as RawAlert).parseStatus));

  for (let index = 0; index < targets.length; index += 400) {
    const batch = adminDb().batch();
    for (const doc of targets.slice(index, index + 400)) {
      batch.set(
        doc.ref,
        { parseStatus: "ignored", reviewedAt: now } as unknown as RawAlert,
        { merge: true },
      );
    }
    await batch.commit();
  }

  await collections.audit().doc().set({
    actor: session.email,
    action: "alert.sender_ignore",
    txnId: null,
    before: null,
    after: { sender: key, dismissed: targets.length },
    at: now,
  });

  revalidatePath("/sources");
  revalidatePath("/ledger");
}

/** Undo an ignore rule. Messages already dismissed stay dismissed. */
export async function restoreSenderAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = formData.get("id");
  if (typeof id !== "string" || id.length === 0) return;

  const batch = adminDb().batch();
  batch.delete(collections.ignoredSenders().doc(id));
  auditWrite(batch, {
    actor: session.email,
    action: "alert.sender_restore",
    before: null,
    after: { sender: id },
  });
  await batch.commit();

  revalidatePath("/sources");
}
