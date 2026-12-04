"use server";

import { revalidatePath } from "next/cache";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { parseRupeesToPaise } from "@/lib/money";
import { accountInputSchema } from "@/lib/schemas";
import type { FormState } from "@/lib/form-state";
import type { Account } from "@/lib/types";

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
  };
}

export async function saveAccountAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();

  const id = field(formData, "id");
  const limitRaw = field(formData, "creditLimit");

  const parsed = accountInputSchema.safeParse({
    name: field(formData, "name"),
    kind: field(formData, "kind") || "bank",
    institution: nullable(field(formData, "institution")),
    last4: nullable(field(formData, "last4")),
    creditLimitPaise: limitRaw === "" ? null : parseRupeesToPaise(limitRaw),
    statementDay: optionalInt(field(formData, "statementDay")),
    paymentDays: optionalInt(field(formData, "paymentDays")),
  });

  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "That account is not valid." };
  }

  const values = parsed.data;
  try {
    const ref = id ? collections.accounts().doc(id) : collections.accounts().doc();
    const snapshot = id ? await ref.get() : null;
    if (id && !snapshot?.exists) {
      return { status: "error", message: "That account no longer exists." };
    }
    const before = snapshot?.exists ? (snapshot.data() as Account) : null;
    const after: Account = {
      ...(before ?? {}),
      ...values,
      isActive: before?.isActive ?? true,
      createdAt: before?.createdAt ?? (FieldValue.serverTimestamp() as unknown as Timestamp),
      updatedAt: FieldValue.serverTimestamp() as unknown as Timestamp,
    };

    // The account and its audit row land together, or not at all.
    const batch = adminDb().batch();
    batch.set(ref, after);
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
