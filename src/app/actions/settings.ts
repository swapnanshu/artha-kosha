"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { requireOwner } from "@/lib/auth/verify-owner";
import { adminDb } from "@/lib/firebase/admin";
import { auditWrite } from "@/lib/firestore/audit";
import { collections } from "@/lib/firestore/collections";
import { createBackup } from "@/lib/backup/writer";
import { pruneBackups } from "@/lib/backup/prune";
import { merchantRuleKey, normalizeMerchant } from "@/lib/merchant";
import { parseRupeesToPaise } from "@/lib/money";
import {
  categoryCreateSchema,
  categoryUpdateSchema,
  merchantRuleInputSchema,
  recurringDebitInputSchema,
  STRUCTURAL_CATEGORY_IDS,
  type RecurringDebitInput,
} from "@/lib/schemas";
import { countTxnsForCategory, listCategories } from "@/lib/queries/categories";
import type { FormState } from "@/lib/form-state";
import type { Category, MerchantRule, RecurringDebit } from "@/lib/types";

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

function optionalNumber(value: string): number | null {
  if (value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function serverNow(): Timestamp {
  return FieldValue.serverTimestamp() as unknown as Timestamp;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong. Try again.";
}

function refreshCategories(): void {
  revalidatePath("/settings");
  revalidatePath("/ledger");
  revalidatePath("/dashboard");
}

function slugOf(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

function isStructural(id: string): boolean {
  return (STRUCTURAL_CATEGORY_IDS as readonly string[]).includes(id);
}

/* ------------------------------------------------------------------ *
 * Merchant rules
 * ------------------------------------------------------------------ */

function ruleSnapshot(rule: Partial<MerchantRule>): Record<string, unknown> {
  return {
    token: rule.token ?? null,
    categoryId: rule.categoryId ?? null,
    accountId: rule.accountId ?? null,
    autoApply: rule.autoApply ?? null,
  };
}

/** Teach the app a merchant without waiting for a transaction to arrive. */
export async function createRuleAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();

  const parsed = merchantRuleInputSchema.safeParse({
    token: field(formData, "token"),
    categoryId: field(formData, "categoryId"),
    accountId: nullable(field(formData, "accountId")),
    autoApply: field(formData, "autoApply") === "on",
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "That rule is not valid." };
  }

  const values = parsed.data;
  const normalised = normalizeMerchant(values.token);
  if (!normalised) {
    return { status: "error", message: "That merchant name cannot be turned into a token." };
  }
  const key = merchantRuleKey(normalised);
  if (!key) return { status: "error", message: "That merchant name cannot be turned into a token." };

  try {
    const category = await collections.categories().doc(values.categoryId).get();
    if (!category.exists) {
      return { status: "error", message: "That category no longer exists." };
    }

    const ref = collections.merchantRules().doc(key);
    const snapshot = await ref.get();
    const before = snapshot.exists ? (snapshot.data() as MerchantRule) : null;

    // Overwriting keeps the history: hits and the last-used time belong to the
    // merchant, not to the rule document being replaced.
    const after: MerchantRule = {
      token: normalised,
      categoryId: values.categoryId,
      accountId: values.accountId,
      autoApply: values.autoApply,
      hitCount: before?.hitCount ?? 0,
      lastUsedAt: before?.lastUsedAt ?? null,
    };

    const batch = adminDb().batch();
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: before ? "rule.update" : "rule.create",
      before: before ? ruleSnapshot(before) : null,
      after: ruleSnapshot(after),
    });
    await batch.commit();

    revalidatePath("/settings");
    return {
      status: "ok",
      message: before ? `Rule for ${normalised} replaced.` : `Rule for ${normalised} saved.`,
      id: key,
    };
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }
}

export async function updateRuleAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return { status: "error", message: "That rule no longer exists." };

  const parsed = merchantRuleInputSchema
    .pick({ categoryId: true, accountId: true, autoApply: true })
    .safeParse({
      categoryId: field(formData, "categoryId"),
      accountId: nullable(field(formData, "accountId")),
      autoApply: field(formData, "autoApply") === "on",
    });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "That rule is not valid." };
  }

  try {
    const category = await collections.categories().doc(parsed.data.categoryId).get();
    if (!category.exists) {
      return { status: "error", message: "That category no longer exists." };
    }

    const ref = collections.merchantRules().doc(id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return { status: "error", message: "That rule no longer exists." };
    const before = snapshot.data() as MerchantRule;

    const after: MerchantRule = {
      ...before,
      categoryId: parsed.data.categoryId,
      accountId: parsed.data.accountId,
      autoApply: parsed.data.autoApply,
    };

    const batch = adminDb().batch();
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: "rule.update",
      before: ruleSnapshot(before),
      after: ruleSnapshot(after),
    });
    await batch.commit();

    revalidatePath("/settings");
    return { status: "ok", message: "Rule updated.", id };
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }
}

export async function deleteRuleAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return;

  const ref = collections.merchantRules().doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const before = snapshot.data() as MerchantRule;

  const batch = adminDb().batch();
  batch.delete(ref);
  auditWrite(batch, {
    actor: session.email,
    action: "rule.delete",
    before: ruleSnapshot(before),
    after: null,
  });
  await batch.commit();

  revalidatePath("/settings");
}

/* ------------------------------------------------------------------ *
 * Recurring mandates
 * ------------------------------------------------------------------ */

function mandateSnapshot(mandate: Partial<RecurringDebit>): Record<string, unknown> {
  return {
    label: mandate.label ?? null,
    categoryId: mandate.categoryId ?? null,
    accountId: mandate.accountId ?? null,
    direction: mandate.direction ?? null,
    amountPaise: mandate.amountPaise ?? null,
    tolerancePercent: mandate.tolerancePercent ?? null,
    dayOfMonth: mandate.dayOfMonth ?? null,
    dayTolerance: mandate.dayTolerance ?? null,
    senderPattern: mandate.senderPattern ?? null,
    paymentMode: mandate.paymentMode ?? null,
    isActive: mandate.isActive ?? null,
  };
}

type MandateParse =
  | { ok: true; values: RecurringDebitInput; id: string }
  | { ok: false; message: string };

function parseMandateForm(formData: FormData): MandateParse {
  const amountPaise = parseRupeesToPaise(field(formData, "amount"));
  if (amountPaise === null) {
    return { ok: false, message: "Enter a positive amount, for example 1084.00." };
  }

  const parsed = recurringDebitInputSchema.safeParse({
    label: field(formData, "label"),
    categoryId: field(formData, "categoryId"),
    accountId: nullable(field(formData, "accountId")),
    direction: field(formData, "direction") || "debit",
    amountPaise,
    tolerancePercent: optionalNumber(field(formData, "tolerancePercent")) ?? 0,
    dayOfMonth: optionalInt(field(formData, "dayOfMonth")),
    dayTolerance: optionalInt(field(formData, "dayTolerance")) ?? 5,
    senderPattern: nullable(field(formData, "senderPattern").toLowerCase()),
    paymentMode: nullable(field(formData, "paymentMode")),
  });
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues[0]?.message ?? "That mandate is not valid." };
  }

  return { ok: true, values: parsed.data, id: field(formData, "id") };
}

function previewHref(values: RecurringDebitInput, id: string): string {
  const query = new URLSearchParams({ tab: "mandates", preview: "1" });
  if (id) query.set("id", id);
  query.set("label", values.label);
  query.set("categoryId", values.categoryId);
  if (values.accountId) query.set("accountId", values.accountId);
  query.set("direction", values.direction);
  query.set("amountPaise", String(values.amountPaise));
  query.set("tolerancePercent", String(values.tolerancePercent));
  if (values.dayOfMonth !== null) query.set("dayOfMonth", String(values.dayOfMonth));
  query.set("dayTolerance", String(values.dayTolerance));
  if (values.senderPattern) query.set("senderPattern", values.senderPattern);
  if (values.paymentMode) query.set("paymentMode", values.paymentMode);
  return `/settings?${query.toString()}`;
}

/**
 * Read-only impact preview: the draft goes into the URL, where the Mandates tab
 * reads it back. Nothing is written on this path.
 */
export async function previewMandateAction(formData: FormData): Promise<void> {
  await requireOwner();
  const parsed = parseMandateForm(formData);
  if (!parsed.ok) {
    redirect(`/settings?tab=mandates&previewError=${encodeURIComponent(parsed.message)}`);
  }
  redirect(previewHref(parsed.values, parsed.id));
}

export async function saveMandateAction(_previous: FormState, formData: FormData): Promise<FormState> {
  const session = await requireOwner();
  const parsed = parseMandateForm(formData);
  if (!parsed.ok) return { status: "error", message: parsed.message };

  const { values, id } = parsed;
  try {
    const category = await collections.categories().doc(values.categoryId).get();
    if (!category.exists) {
      return { status: "error", message: "That category no longer exists." };
    }

    const ref = id ? collections.recurringDebits().doc(id) : collections.recurringDebits().doc();
    const snapshot = id ? await ref.get() : null;
    if (id && !snapshot?.exists) {
      return { status: "error", message: "That mandate no longer exists." };
    }
    const before = snapshot?.exists ? (snapshot.data() as RecurringDebit) : null;

    const after: RecurringDebit = {
      ...values,
      isActive: before?.isActive ?? true,
      hitCount: before?.hitCount ?? 0,
      lastMatchedAt: before?.lastMatchedAt ?? null,
      createdAt: before?.createdAt ?? serverNow(),
      updatedAt: serverNow(),
    };

    const batch = adminDb().batch();
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: before ? "mandate.update" : "mandate.create",
      before: before ? mandateSnapshot(before) : null,
      after: mandateSnapshot(after),
    });
    await batch.commit();

    revalidatePath("/settings");
    return {
      status: "ok",
      message: before ? "Mandate updated." : "Mandate created.",
      id: ref.id,
    };
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }
}

/**
 * Deactivating is the default: the document stays so its history and id keep
 * working. A hard delete needs the explicit `intent=delete` button.
 */
export async function deleteMandateAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return;
  const intent = field(formData, "intent");

  const ref = collections.recurringDebits().doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const before = snapshot.data() as RecurringDebit;

  const batch = adminDb().batch();
  if (intent === "delete") {
    batch.delete(ref);
    auditWrite(batch, {
      actor: session.email,
      action: "mandate.delete",
      before: mandateSnapshot(before),
      after: null,
    });
  } else {
    const after: RecurringDebit = { ...before, isActive: false, updatedAt: serverNow() };
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: "mandate.deactivate",
      before: mandateSnapshot(before),
      after: mandateSnapshot(after),
    });
  }
  await batch.commit();

  revalidatePath("/settings");
}

/* ------------------------------------------------------------------ *
 * Categories
 * ------------------------------------------------------------------ */

function categorySnapshot(category: Partial<Category>): Record<string, unknown> {
  return {
    name: category.name ?? null,
    kind: category.kind ?? null,
    color: category.color ?? null,
    sortOrder: category.sortOrder ?? null,
    isArchived: category.isArchived ?? false,
  };
}

export async function createCategoryAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const session = await requireOwner();

  const parsed = categoryCreateSchema.safeParse({
    name: field(formData, "name"),
    kind: field(formData, "kind"),
    color: field(formData, "color"),
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "That category is not valid." };
  }

  const values = parsed.data;
  const slug = slugOf(values.name);
  if (slug.length < 2) {
    return { status: "error", message: "That name cannot be turned into a category id." };
  }

  try {
    const ref = collections.categories().doc(slug);
    const existing = await ref.get();
    if (existing.exists) {
      return { status: "error", message: "A category with that name already exists." };
    }

    const current = await listCategories();
    const sortOrder = current.reduce((max, category) => Math.max(max, category.sortOrder ?? 0), 0) + 1;

    const after: Category = {
      name: values.name,
      slug,
      kind: values.kind,
      color: values.color,
      sortOrder,
      isSystem: false,
      isArchived: false,
    };

    const batch = adminDb().batch();
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: "category.create",
      before: null,
      after: categorySnapshot(after),
    });
    await batch.commit();

    refreshCategories();
    return { status: "ok", message: `${values.name} added.`, id: slug };
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }
}

/** `kind` is not read here at all: the schema has no field for it (ADR-05). */
export async function updateCategoryAction(
  _previous: FormState,
  formData: FormData,
): Promise<FormState> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return { status: "error", message: "That category no longer exists." };

  const parsed = categoryUpdateSchema.safeParse({
    name: field(formData, "name"),
    color: field(formData, "color"),
    sortOrder: optionalInt(field(formData, "sortOrder")) ?? 0,
  });
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "That category is not valid." };
  }

  try {
    const ref = collections.categories().doc(id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return { status: "error", message: "That category no longer exists." };
    const before = snapshot.data() as Category;

    const after: Category = { ...before, ...parsed.data };
    const batch = adminDb().batch();
    batch.set(ref, after);
    auditWrite(batch, {
      actor: session.email,
      action: "category.update",
      before: categorySnapshot(before),
      after: categorySnapshot(after),
    });
    await batch.commit();

    refreshCategories();
    return { status: "ok", message: "Category updated.", id };
  } catch (error) {
    return { status: "error", message: messageOf(error) };
  }
}

export async function archiveCategoryAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id || isStructural(id)) return;

  const ref = collections.categories().doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const before = snapshot.data() as Category;
  if (before.isArchived) return;

  const after: Category = { ...before, isArchived: true };
  const batch = adminDb().batch();
  batch.set(ref, after);
  auditWrite(batch, {
    actor: session.email,
    action: "category.archive",
    before: categorySnapshot(before),
    after: categorySnapshot(after),
  });
  await batch.commit();

  refreshCategories();
}

export async function restoreCategoryAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return;

  const ref = collections.categories().doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;
  const before = snapshot.data() as Category;
  if (!before.isArchived) return;

  const after: Category = { ...before, isArchived: false };
  const batch = adminDb().batch();
  batch.set(ref, after);
  auditWrite(batch, {
    actor: session.email,
    action: "category.restore",
    before: categorySnapshot(before),
    after: categorySnapshot(after),
  });
  await batch.commit();

  refreshCategories();
}

/**
 * Deletion is only allowed for an unused category. The count is a real query,
 * re-run here so a stale page cannot delete something in use; split lines cannot
 * be counted with a query, so the UI states the archive rule instead.
 */
export async function deleteCategoryAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id || isStructural(id)) return;

  const ref = collections.categories().doc(id);
  const snapshot = await ref.get();
  if (!snapshot.exists) return;

  const used = await countTxnsForCategory(id);
  if (used > 0) {
    revalidatePath("/settings");
    return;
  }

  const before = snapshot.data() as Category;
  const batch = adminDb().batch();
  batch.delete(ref);
  auditWrite(batch, {
    actor: session.email,
    action: "category.delete",
    before: categorySnapshot(before),
    after: null,
  });
  await batch.commit();

  refreshCategories();
}

/* ------------------------------------------------------------------ *
 * Senders and data
 * ------------------------------------------------------------------ */

/** Undo an ignore rule. Messages already dismissed stay dismissed. */
export async function restoreSenderAction(formData: FormData): Promise<void> {
  const session = await requireOwner();
  const id = field(formData, "id");
  if (!id) return;

  const batch = adminDb().batch();
  batch.delete(collections.ignoredSenders().doc(id));
  auditWrite(batch, {
    actor: session.email,
    action: "alert.sender_restore",
    before: null,
    after: { sender: id },
  });
  await batch.commit();

  revalidatePath("/settings");
  revalidatePath("/sources");
}

/** The same snapshot the 08:00 cron writes, on demand. */
export async function createBackupAction(): Promise<void> {
  await requireOwner();
  try {
    await createBackup({ kind: "manual" });
    await pruneBackups();
  } catch (error) {
    console.error("[backup] manual run failed", error);
  }
  revalidatePath("/settings");
  revalidatePath("/sources");
}
