"use server";

import { revalidatePath } from "next/cache";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { accountFields } from "@/lib/account-fields";
import { istDate, istDayParts, parseIstDateTime } from "@/lib/dates";
import { parseRupeesToPaise } from "@/lib/money";
import { accountInputSchema } from "@/lib/schemas";
import type { FormState } from "@/lib/form-state";
import type { Account, BalanceAnchor } from "@/lib/types";

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function nullable(value: string): string | null {
  return value === "" ? null : value;
}

function optionalInt(value: string): number | null {
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

/** The account fields the audit trail records, without timestamps. */
function snapshotOfAccount(account: Partial<Account>): Record<string, unknown> {
  return {
    name: account.name ?? null,
    kind: account.kind ?? null,
    institution: account.institution ?? null,
    last4: account.last4 ?? null,
    creditLimitPaise: account.creditLimitPaise ?? null,
    statementDay: account.statementDay ?? null,
    paymentDays: account.paymentDays ?? null,
    isActive: account.isActive ?? null,
    openingBalancePaise: account.openingBalancePaise ?? null,
    openingBalanceAt: account.openingBalanceAt ?? null,
  };
}

export async function saveAccountAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();

  const id = field(formData, "id");
  const limitRaw = field(formData, "creditLimit");

  const openingRaw = field(formData, "openingBalance");
  const openingPaise = openingRaw === "" ? null : parseRupeesToPaise(openingRaw);
  if (openingRaw !== "" && openingPaise === null) {
    return { status: "error", message: "Enter a positive opening balance, for example 25000.00." };
  }
  const openingAtRaw = field(formData, "openingBalanceAt");
  const openingAt = openingAtRaw === "" ? null : parseIstDateTime(openingAtRaw);
  if (openingAtRaw !== "" && !openingAt) {
    return { status: "error", message: "That opening balance date could not be read." };
  }

  const parsed = accountInputSchema.safeParse({
    name: field(formData, "name"),
    kind: field(formData, "kind") || "bank",
    institution: nullable(field(formData, "institution")),
    last4: nullable(field(formData, "last4")),
    creditLimitPaise: limitRaw === "" ? null : parseRupeesToPaise(limitRaw),
    statementDay: optionalInt(field(formData, "statementDay")),
    paymentDays: optionalInt(field(formData, "paymentDays")),
    openingBalancePaise: openingPaise,
    openingBalanceAt: openingAt,
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "That account is not valid.",
    };
  }

  const values = parsed.data;
  // A kind that cannot carry a field never stores one: switching a card to a
  // wallet must not leave a stale limit and statement window behind.
  const supported = accountFields(values.kind);

  // A card's stated balance is what is owed, stored negative so one sign
  // convention holds everywhere: credits add, debits subtract.
  const signedOpening =
    values.openingBalancePaise === null
      ? null
      : values.kind === "credit_card"
        ? -Math.abs(values.openingBalancePaise)
        : values.openingBalancePaise;
  const keepsExistingAnchor = signedOpening === null;

  try {
    const ref = id ? collections.accounts().doc(id) : collections.accounts().doc();
    const snapshot = id ? await ref.get() : null;
    if (id && !snapshot?.exists) {
      return { status: "error", message: "That account no longer exists." };
    }
    const before = snapshot?.exists ? (snapshot.data() as Account) : null;

    // An anchor sits at the start of the IST month it is stated for: the month's
    // own movements happened after it, so the balance library applies them.
    const parts = values.openingBalanceAt ? istDayParts(values.openingBalanceAt) : null;
    const anchorInstant =
      !keepsExistingAnchor && parts
        ? Timestamp.fromDate(istDate(parts.year, parts.month, 1))
        : null;

    const after: Account = {
      ...(before ?? {}),
      ...values,
      institution: supported.institution ? values.institution : null,
      last4: supported.last4 ? values.last4 : null,
      creditLimitPaise: supported.creditLimit ? values.creditLimitPaise : null,
      statementDay: supported.statement ? values.statementDay : null,
      paymentDays: supported.statement ? values.paymentDays : null,
      openingBalancePaise: keepsExistingAnchor
        ? (before?.openingBalancePaise ?? null)
        : signedOpening,
      openingBalanceAt: keepsExistingAnchor ? (before?.openingBalanceAt ?? null) : anchorInstant,
      isActive: before?.isActive ?? true,
      createdAt: before?.createdAt ?? (FieldValue.serverTimestamp() as unknown as Timestamp),
      updatedAt: FieldValue.serverTimestamp() as unknown as Timestamp,
    };

    // The account, its new anchor and the audit row land together, or not at all.
    const batch = adminDb().batch();
    batch.set(ref, after);
    if (anchorInstant && signedOpening !== null) {
      const anchor: BalanceAnchor = {
        accountId: ref.id,
        balancePaise: signedOpening,
        at: anchorInstant,
        source: "manual",
        note: null,
        createdAt: FieldValue.serverTimestamp() as unknown as Timestamp,
      };
      batch.set(collections.balanceAnchors().doc(), anchor);
    }
    auditWrite(batch, {
      actor: session.email,
      action: id ? "account.update" : "account.create",
      before: before ? snapshotOfAccount(before) : null,
      after: snapshotOfAccount(after),
    });
    await batch.commit();

    revalidatePath("/accounts");
    revalidatePath("/ledger");
    revalidatePath("/dashboard");
    return { status: "ok", message: id ? "Account updated." : "Account added." };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : "Could not save that account.",
    };
  }
}

/** Accounts are never deleted while transactions point at them; they go inactive. */
export async function toggleAccountAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return;
  const active = field(formData, "active") === "true";

  const ref = collections.accounts().doc(id);
  const snapshot = await ref.get();
  const before = snapshot.exists ? (snapshot.data() as Account) : null;
  if (!before) return;

  const after: Account = {
    ...before,
    isActive: !active,
    updatedAt: FieldValue.serverTimestamp() as unknown as Timestamp,
  };
  const batch = adminDb().batch();
  batch.set(ref, after);
  auditWrite(batch, {
    actor: session.email,
    action: after.isActive ? "account.activate" : "account.deactivate",
    before: snapshotOfAccount(before),
    after: snapshotOfAccount(after),
  });
  await batch.commit();

  revalidatePath("/accounts");
  revalidatePath("/ledger");
}
