import "./env";

import { beforeEach, describe, expect, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { idleForm } from "@/lib/form-state";
import type { Account } from "@/lib/types";
import { resetAndSeed } from "./harness";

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

const account = await import("@/app/actions/account");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

async function onlyAccount(): Promise<Account & { id: string }> {
  const snapshot = await collections.accounts().get();
  expect(snapshot.size).toBe(1);
  const doc = snapshot.docs[0]!;
  return { ...(doc.data() as Account), id: doc.id };
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("account fields by kind", () => {
  test("a card keeps its limit and window; switching to a wallet clears them", async () => {
    const created = await account.saveAccountAction(
      idleForm,
      form({
        name: "Legend",
        kind: "credit_card",
        institution: "HDFC",
        last4: "3456",
        creditLimit: "50000",
        statementDay: "3",
        paymentDays: "20",
      }),
    );
    expect(created.status).toBe("ok");

    let saved = await onlyAccount();
    expect(saved.creditLimitPaise).toBe(5_000_000);
    expect(saved.statementDay).toBe(3);
    expect(saved.paymentDays).toBe(20);

    const updated = await account.saveAccountAction(
      idleForm,
      form({ id: saved.id, name: "Legend", kind: "wallet", institution: "HDFC" }),
    );
    expect(updated.status).toBe("ok");

    saved = await onlyAccount();
    expect(saved.kind).toBe("wallet");
    expect(saved.creditLimitPaise).toBeNull();
    expect(saved.statementDay).toBeNull();
    expect(saved.paymentDays).toBeNull();
    expect(saved.last4).toBeNull();
    expect(saved.institution).toBe("HDFC");
  });

  test("a posted card limit on a bank account is dropped", async () => {
    const created = await account.saveAccountAction(
      idleForm,
      form({
        name: "SBI Savings",
        kind: "bank",
        institution: "SBI",
        last4: "6035",
        creditLimit: "90000",
        statementDay: "12",
        paymentDays: "15",
      }),
    );
    expect(created.status).toBe("ok");

    const saved = await onlyAccount();
    expect(saved.creditLimitPaise).toBeNull();
    expect(saved.statementDay).toBeNull();
    expect(saved.paymentDays).toBeNull();
    expect(saved.last4).toBe("6035");
  });
});
