import "./env";

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { idleForm } from "@/lib/form-state";
import type { RawAlert } from "@/lib/types";
import { ACTOR, resetDb } from "./harness";

// The Server Actions are the code under test, but auth and Next's request
// cache are not: this suite is about what lands in Firestore.
mock.module("@/lib/auth/verify-owner", () => ({
  requireOwner: async () => ({ uid: "emulator-owner", email: ACTOR }),
  getOwnerSession: async () => ({ uid: "emulator-owner", email: ACTOR }),
  NotOwnerError: class NotOwnerError extends Error {},
  SESSION_COOKIE: "__session",
}));
mock.module("next/cache", () => ({
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
}));
// The settings actions import `redirect`; there is no request scope here, so the
// real navigation module (and its React client context) must never load.
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const accountActions = await import("@/app/actions/account");
const sourceActions = await import("@/app/actions/sources");
const settingsActions = await import("@/app/actions/settings");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

async function auditRows() {
  const snapshot = await collections.audit().orderBy("at").get();
  return snapshot.docs.map((doc) => doc.data());
}

beforeEach(async () => {
  await resetDb();
});

describe("account and alert mutations leave exactly one audit row each", () => {
  test("create, edit, deactivate, dismiss and restore are all recorded", async () => {
    // Create
    const created = await accountActions.saveAccountAction(
      idleForm,
      form({
        name: "Emulator Bank",
        kind: "bank",
        institution: "Emulator Bank",
        last4: "1234",
        creditLimit: "",
        statementDay: "",
        paymentDays: "",
      }),
    );
    expect(created.status).toBe("ok");

    const accounts = await collections.accounts().get();
    expect(accounts.size).toBe(1);
    const accountId = accounts.docs[0]!.id;

    // Edit
    const updated = await accountActions.saveAccountAction(
      idleForm,
      form({
        id: accountId,
        name: "Emulator Bank Edited",
        kind: "credit_card",
        institution: "Emulator Bank",
        last4: "1234",
        creditLimit: "50000",
        statementDay: "12",
        paymentDays: "20",
      }),
    );
    expect(updated.status).toBe("ok");

    // Deactivate (the form sends the current `active` flag, which is toggled)
    await accountActions.toggleAccountAction(form({ id: accountId, active: "true" }));

    // A pending alert to dismiss
    await collections
      .rawAlerts()
      .doc("emulator_alert_1")
      .set({
        sourceId: "gmail-emulator",
        externalId: "emulator_alert_1",
        from: "alerts@examplebank.com",
        subject: "A transaction alert",
        receivedAt: Timestamp.now(),
        body: "Rs. 500 debited",
        parseStatus: "unparsed",
        confidence: 0,
        templateId: null,
        templateVersion: null,
        candidate: null,
        txnId: null,
        reviewedAt: null,
      } as unknown as RawAlert);

    await sourceActions.dismissAlertAction(form({ id: "emulator_alert_1" }));

    // An ignored sender to restore
    await collections
      .ignoredSenders()
      .doc("alerts@examplebank.com")
      .set({
        sender: "alerts@examplebank.com",
        label: "alerts@examplebank.com",
        hitCount: 1,
        createdAt: Timestamp.now(),
        lastUsedAt: Timestamp.now(),
      });
    await settingsActions.restoreSenderAction(form({ id: "alerts@examplebank.com" }));

    const rows = await auditRows();
    const actions = rows.map((row) => row.action).sort();
    expect(actions).toEqual([
      "account.create",
      "account.deactivate",
      "account.update",
      "alert.dismiss",
      "alert.sender_restore",
    ]);
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.actor).toBe(ACTOR);
    }

    // The trailing "exactly one row" check: no action was written twice.
    const counts = new Map<string, number>();
    for (const action of actions) counts.set(action, (counts.get(action) ?? 0) + 1);
    for (const count of counts.values()) expect(count).toBe(1);

    // And the mutations themselves stuck.
    const account = await collections.accounts().doc(accountId).get();
    expect(account.data()?.isActive).toBe(false);
    const dismissed = await collections.rawAlerts().doc("emulator_alert_1").get();
    expect(dismissed.data()?.parseStatus).toBe("ignored");
    const restored = await collections.ignoredSenders().doc("alerts@examplebank.com").get();
    expect(restored.exists).toBe(false);
  });
});
