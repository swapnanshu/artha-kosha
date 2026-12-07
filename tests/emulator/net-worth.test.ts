import "./env";

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { loadNetWorth } from "@/lib/queries/balances";
import { idleForm } from "@/lib/form-state";
import { yearMonthInIst } from "@/lib/dates";
import { resetAndSeed } from "./harness";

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
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  },
}));

const accountActions = await import("@/app/actions/account");

function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

const monthStart = `${yearMonthInIst(new Date())}-01`;

async function addBank(name: string, balance?: string): Promise<string> {
  const saved = await accountActions.saveAccountAction(
    idleForm,
    form({ name, kind: "bank", institution: "HDFC Bank", last4: "1234" }),
  );
  expect(saved.status).toBe("ok");
  const snapshot = await collections.accounts().where("name", "==", name).get();
  const id = snapshot.docs[0]!.id;
  if (balance) {
    const anchored = await accountActions.saveAccountAction(
      idleForm,
      form({
        id,
        name,
        kind: "bank",
        institution: "HDFC Bank",
        last4: "1234",
        openingBalance: balance,
        openingBalanceAt: monthStart,
      }),
    );
    expect(anchored.status).toBe("ok");
  }
  return id;
}

async function addCard(): Promise<string> {
  const saved = await accountActions.saveAccountAction(
    idleForm,
    form({
      name: "ICICI Card",
      kind: "credit_card",
      institution: "ICICI Bank",
      last4: "8812",
      creditLimit: "100000",
      statementDay: "12",
      paymentDays: "20",
      openingBalance: "12400",
      openingBalanceAt: monthStart,
    }),
  );
  expect(saved.status).toBe("ok");
  const snapshot = await collections.accounts().where("name", "==", "ICICI Card").get();
  return snapshot.docs[0]!.id;
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("net worth", () => {
  test("a bank and a card split into assets and liabilities", async () => {
    await addBank("HDFC Savings", "50000");
    await addCard();

    const net = await loadNetWorth();
    expect(net.totalPaise).toBe(3_760_000);
    expect(net.assetsPaise).toBe(5_000_000);
    expect(net.liabilitiesPaise).toBe(1_240_000);
    expect(net.anchoredCount).toBe(2);
    expect(net.unanchoredCount).toBe(0);
    expect(net.accountCount).toBe(2);
  });

  test("an account with no anchor makes the total partial instead of zero", async () => {
    await addBank("HDFC Savings", "50000");
    await addCard();
    await addBank("Cash Wallet");

    const net = await loadNetWorth();
    // The unanchored account is left out, not counted as ₹0.
    expect(net.totalPaise).toBe(3_760_000);
    expect(net.anchoredCount).toBe(2);
    expect(net.unanchoredCount).toBe(1);
    expect(net.accountCount).toBe(3);
  });

  test("no anchors at all reports nothing to total", async () => {
    await addBank("Empty Bank");

    const net = await loadNetWorth();
    expect(net.anchoredCount).toBe(0);
    expect(net.unanchoredCount).toBe(1);
    expect(net.totalPaise).toBe(0);
    expect(net.oldestAnchorAt).toBeNull();
  });

  test("an inactive account is left out of net worth", async () => {
    await addBank("HDFC Savings", "50000");
    const id = await addCard();
    await collections.accounts().doc(id).update({ isActive: false });

    const net = await loadNetWorth();
    expect(net.totalPaise).toBe(5_000_000);
    expect(net.liabilitiesPaise).toBe(0);
    expect(net.accountCount).toBe(1);
  });
});
