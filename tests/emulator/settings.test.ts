import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { idleForm } from "@/lib/form-state";
import { previewMatches } from "@/lib/ingest/recurring";
import type { RecurringRule } from "@/lib/ingest/recurring";
import { resetAndSeed } from "./harness";

// The actions under test; auth and Next's request cache are not.
import { mock } from "bun:test";
mock.module("@/lib/auth/verify-owner", () => ({
  requireOwner: async () => ({ uid: "emulator-owner", email: "owner@example.com" }),
  getOwnerSession: async () => ({ uid: "emulator-owner", email: "owner@example.com" }),
  NotOwnerError: class NotOwnerError extends Error {},
  SESSION_COOKIE: "__session",
}));
mock.module("next/cache", () => ({
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
}));
// `redirect` is only used by the preview path; the test environment has no
// request scope, so the real navigation module (and its React client context)
// must never load.
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const settings = await import("@/app/actions/settings");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

async function auditCount(): Promise<number> {
  const snapshot = await collections.audit().get();
  return snapshot.size;
}

async function auditActions(): Promise<string[]> {
  const snapshot = await collections.audit().orderBy("at").get();
  return snapshot.docs.map((doc) => doc.data().action);
}

/** Every mutation must leave exactly one trail row. */
async function withAudit(run: () => Promise<unknown>): Promise<number> {
  const before = await auditCount();
  await run();
  return (await auditCount()) - before;
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("categories", () => {
  test("create, update, archive, restore, refuse a used delete, delete unused", async () => {
    expect(
      await withAudit(async () => {
        const result = await settings.createCategoryAction(
          idleForm,
          form({ name: "Pets", kind: "expense", color: "#16a34a" }),
        );
        expect(result.status).toBe("ok");
      }),
    ).toBe(1);

    const created = await collections.categories().doc("pets").get();
    expect(created.exists).toBe(true);
    expect(created.data()?.sortOrder).toBeGreaterThan(0);

    expect(
      await withAudit(async () => {
        const result = await settings.updateCategoryAction(
          idleForm,
          form({ id: "pets", name: "Pets & Vet", color: "#f97316", sortOrder: "9" }),
        );
        expect(result.status).toBe("ok");
      }),
    ).toBe(1);

    // A crafted `kind` in the payload changes nothing: the schema has no field.
    await settings.updateCategoryAction(
      idleForm,
      form({ id: "pets", name: "Pets & Vet", color: "#f97316", sortOrder: "9", kind: "income" }),
    );
    const edited = await collections.categories().doc("pets").get();
    expect(edited.data()?.kind).toBe("expense");
    expect(edited.data()?.name).toBe("Pets & Vet");

    await settings.archiveCategoryAction(form({ id: "pets" }));
    expect((await collections.categories().doc("pets").get()).data()?.isArchived).toBe(true);

    await settings.restoreCategoryAction(form({ id: "pets" }));
    expect((await collections.categories().doc("pets").get()).data()?.isArchived).toBeFalsy();

    // Structural categories can never be archived.
    await settings.archiveCategoryAction(form({ id: "self-transfer" }));
    expect(
      (await collections.categories().doc("self-transfer").get()).data()?.isArchived,
    ).toBeFalsy();

    // A used category is refused, even when the page said otherwise.
    await collections.txn().doc("emulator_used_pets").set({
      amountPaise: 1000,
      direction: "debit",
      categoryId: "pets",
      accountId: null,
      occurredAt: Timestamp.now(),
      yearMonth: "2026-12",
      paymentMode: "upi",
      deletedAt: null,
      splits: [],
    } as unknown as import("@/lib/types").Txn);
    const before = await auditCount();
    await settings.deleteCategoryAction(form({ id: "pets" }));
    expect(await auditCount()).toBe(before);
    expect((await collections.categories().doc("pets").get()).exists).toBe(true);

    await collections.txn().doc("emulator_used_pets").delete();

    expect(await withAudit(() => settings.deleteCategoryAction(form({ id: "pets" })))).toBe(1);
    expect((await collections.categories().doc("pets").get()).exists).toBe(false);

    expect(await auditActions()).toContain("category.create");
    expect(await auditActions()).toContain("category.update");
    expect(await auditActions()).toContain("category.archive");
    expect(await auditActions()).toContain("category.restore");
    expect(await auditActions()).toContain("category.delete");
  });
});

describe("merchant rules", () => {
  test("create twice overwrites, an edit disables auto-apply, delete removes", async () => {
    expect(
      await withAudit(() =>
        settings.createRuleAction(
          idleForm,
          form({ token: "SWIGGY", categoryId: "dining", accountId: "", autoApply: "on" }),
        ),
      ),
    ).toBe(1);

    let rules = await collections.merchantRules().get();
    expect(rules.size).toBe(1);
    const rule = rules.docs[0]!;
    expect(rule.id).toBe("swiggy");
    expect(rule.data().token).toBe("swiggy");
    expect(rule.data().categoryId).toBe("dining");
    expect(rule.data().autoApply).toBe(true);

    // Same token: one document, a `rule.update` row, no duplicate.
    expect(
      await withAudit(() =>
        settings.createRuleAction(
          idleForm,
          form({ token: "swiggy", categoryId: "groceries", accountId: "", autoApply: "on" }),
        ),
      ),
    ).toBe(1);
    rules = await collections.merchantRules().get();
    expect(rules.size).toBe(1);
    expect(rules.docs[0]?.data().categoryId).toBe("groceries");

    expect(
      await withAudit(() =>
        settings.updateRuleAction(
          idleForm,
          form({ id: "swiggy", categoryId: "groceries", accountId: "", autoApply: "" }),
        ),
      ),
    ).toBe(1);
    expect((await collections.merchantRules().doc("swiggy").get()).data()?.autoApply).toBe(false);

    expect(await withAudit(() => settings.deleteRuleAction(form({ id: "swiggy" })))).toBe(1);
    expect((await collections.merchantRules().doc("swiggy").get()).exists).toBe(false);

    const actions = await auditActions();
    expect(actions.filter((action) => action === "rule.create")).toHaveLength(1);
    expect(actions.filter((action) => action === "rule.update")).toHaveLength(2);
    expect(actions.filter((action) => action === "rule.delete")).toHaveLength(1);
  });

  test("a rejected token writes nothing", async () => {
    const before = await auditCount();
    const result = await settings.createRuleAction(idleForm, form({ token: "the", categoryId: "dining" }));
    expect(result.status).toBe("error");
    expect(await auditCount()).toBe(before);
    expect((await collections.merchantRules().get()).size).toBe(0);
  });
});

describe("recurring mandates", () => {
  test("create, deactivate (document kept), then delete", async () => {
    expect(
      await withAudit(async () => {
        const result = await settings.saveMandateAction(
          idleForm,
          form({
            label: "IDBI insurance",
            categoryId: "groceries",
            accountId: "",
            direction: "debit",
            amount: "1084.00",
            tolerancePercent: "30",
            dayOfMonth: "10",
            dayTolerance: "6",
            senderPattern: "CBSAlerts.SBI@",
            paymentMode: "auto_debit",
          }),
        );
        expect(result.status).toBe("ok");
      }),
    ).toBe(1);

    const mandates = await collections.recurringDebits().get();
    expect(mandates.size).toBe(1);
    const mandate = mandates.docs[0]!;
    expect(mandate.data().amountPaise).toBe(108400);
    expect(mandate.data().isActive).toBe(true);
    expect(mandate.data().senderPattern).toBe("cbsalerts.sbi@");

    expect(
      await withAudit(() =>
        settings.deleteMandateAction(form({ id: mandate.id, intent: "deactivate" })),
      ),
    ).toBe(1);
    const deactivated = await collections.recurringDebits().doc(mandate.id).get();
    expect(deactivated.exists).toBe(true);
    expect(deactivated.data()?.isActive).toBe(false);

    expect(
      await withAudit(() => settings.deleteMandateAction(form({ id: mandate.id, intent: "delete" }))),
    ).toBe(1);
    expect((await collections.recurringDebits().doc(mandate.id).get()).exists).toBe(false);

    const actions = await auditActions();
    expect(actions.filter((action) => action === "mandate.create")).toHaveLength(1);
    expect(actions.filter((action) => action === "mandate.deactivate")).toHaveLength(1);
    expect(actions.filter((action) => action === "mandate.delete")).toHaveLength(1);
  });

  test("a preview matches rows without writing anything", async () => {
    const now = Timestamp.now();
    const rule: RecurringRule = {
      id: "preview",
      label: "IDBI insurance",
      categoryId: "groceries",
      accountId: null,
      direction: "debit",
      amountPaise: 108400,
      tolerancePercent: 30,
      dayOfMonth: 10,
      dayTolerance: 6,
      senderPattern: "sbi",
      paymentMode: "auto_debit",
      isActive: true,
      hitCount: 0,
      lastMatchedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    const before = await auditCount();
    const matches = previewMatches(rule, [
      {
        id: "a",
        amountPaise: 108400,
        direction: "debit",
        paymentMode: "auto_debit",
        merchantRaw: "cbsalerts.sbi insurance",
        occurredAt: now.toDate(),
        accountId: null,
      },
      {
        id: "b",
        amountPaise: 500,
        direction: "debit",
        paymentMode: "upi",
        merchantRaw: "swiggy",
        occurredAt: now.toDate(),
        accountId: null,
      },
    ]);
    expect(matches.map((row) => row.id)).toEqual(["a"]);
    expect(await auditCount()).toBe(before);
  });
});
