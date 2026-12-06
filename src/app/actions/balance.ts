"use server";

import { revalidatePath } from "next/cache";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { getMonthStats } from "@/lib/firestore/stats";
import { istDate, istDayParts, yearMonthInIst } from "@/lib/dates";
import { formatPaise, parseRupeesToPaise } from "@/lib/money";
import { loadBalances } from "@/lib/queries/balances";
import type { Account, BalanceAnchor } from "@/lib/types";
import type { FormState } from "@/lib/form-state";

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * "My bank says ₹X" becomes one anchor, one mirrored account field and one audit
 * row, in one batch.
 *
 * The anchor is placed at the start of the current IST month, so the only
 * movements between it and today are this month's, and those are already in the
 * stats document. Subtracting them from the observed balance makes the derived
 * balance equal what the owner just read off the statement. Nothing is guessed:
 * a month document that has never been written is rebuilt from the ledger first.
 */
export async function reconcileBalanceAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();

  const accountId = field(formData, "accountId");
  if (!accountId) return { status: "error", message: "Choose an account to reconcile." };

  // A card is stated as what is owed, so the same positive input works for both.
  const observedRaw = field(formData, "observed");
  const observedPaise = parseRupeesToPaise(observedRaw);
  if (observedPaise === null) {
    return { status: "error", message: "Enter a positive amount, for example 25000.00." };
  }

  const noteRaw = field(formData, "note");
  if (noteRaw.length > 200) {
    return { status: "error", message: "Keep the note under 200 characters." };
  }
  const note = noteRaw === "" ? null : noteRaw;
  const source: BalanceAnchor["source"] = field(formData, "intent") === "statement" ? "statement" : "manual";

  try {
    const ref = collections.accounts().doc(accountId);
    const snapshot = await ref.get();
    if (!snapshot.exists) return { status: "error", message: "That account no longer exists." };
    const account = snapshot.data() as Account;

    const signedObserved = account.kind === "credit_card" ? -observedPaise : observedPaise;

    const now = new Date();
    const currentMonth = yearMonthInIst(now);
    const stats = await getMonthStats(currentMonth);
    const adjustedForPaise = stats.byAccount?.[accountId] ?? 0;

    const parts = istDayParts(now);
    const anchorInstant = istDate(parts.year, parts.month, 1);
    if (anchorInstant.getTime() > now.getTime()) {
      return { status: "error", message: "The anchor date cannot be in the future." };
    }

    const anchorPaise = signedObserved - adjustedForPaise;
    if (!Number.isFinite(anchorPaise)) {
      return { status: "error", message: "That balance could not be recorded." };
    }

    // The old derivation is for the audit row only: the difference is how far
    // the ledger and the bank disagreed, which is information, not an error.
    const before = (await loadBalances()).get(accountId) ?? null;
    const gapPaise = before?.balancePaise == null ? null : before.balancePaise - signedObserved;

    const at = Timestamp.fromDate(anchorInstant);
    const anchor: BalanceAnchor = {
      accountId,
      balancePaise: anchorPaise,
      at,
      source,
      note,
      createdAt: FieldValue.serverTimestamp() as unknown as Timestamp,
    };
    const afterAccount: Account = {
      ...account,
      openingBalancePaise: anchorPaise,
      openingBalanceAt: at,
      updatedAt: FieldValue.serverTimestamp() as unknown as Timestamp,
    };

    const batch = adminDb().batch();
    batch.set(collections.balanceAnchors().doc(), anchor);
    batch.set(ref, afterAccount);
    auditWrite(batch, {
      actor: session.email,
      action: "balance.reconcile",
      before: {
        derivedBalancePaise: before?.balancePaise ?? null,
        anchorPaise: account.openingBalancePaise ?? null,
        anchorAt: account.openingBalanceAt?.toDate().toISOString() ?? null,
      },
      after: {
        anchorPaise,
        balancePaise: signedObserved,
        at: anchorInstant.toISOString(),
        observedPaise: signedObserved,
        adjustedForPaise,
        gapPaise,
      },
    });
    await batch.commit();

    revalidatePath("/accounts");
    revalidatePath("/dashboard");

    const shown =
      account.kind === "credit_card"
        ? `${formatPaise(observedPaise)} owed`
        : formatPaise(observedPaise);
    const gapText =
      gapPaise === null || gapPaise === 0
        ? ""
        : ` The ledger was off by ${formatPaise(Math.abs(gapPaise))}; the anchor records that difference.`;
    return { status: "ok", message: `Reconciled to ${shown}.${gapText}` };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : "Could not reconcile that account.",
    };
  }
}
