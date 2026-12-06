import "./env";

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { createTxn } from "@/lib/firestore/txnWrite";
import { loadBalances } from "@/lib/queries/balances";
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

function bankFields(patch: Record<string, string> = {}) {
  return {
    name: "HDFC Savings",
    kind: "bank",
    institution: "HDFC Bank",
    last4: "1234",
    creditLimit: "",
    statementDay: "",
    paymentDays: "",
    ...patch,
  };
}

async function onlyAccountId(): Promise<string> {
  const snapshot = await collections.accounts().get();
  expect(snapshot.size).toBe(1);
  return snapshot.docs[0]!.id;
}

beforeEach(async () => {
  await resetAndSeed();
});

describe("manual anchors", () => {
  test("a stated balance writes one anchor at the month start and mirrors it", async () => {
    expect((await accountActions.saveAccountAction(idleForm, form(bankFields()))).status).toBe("ok");
    const id = await onlyAccountId();

    const saved = await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "50000", openingBalanceAt: "2026-11-15" })),
    );
    expect(saved.status).toBe("ok");

    const anchors = await collections.balanceAnchors().get();
    expect(anchors.size).toBe(1);
    const anchor = anchors.docs[0]!.data();
    expect(anchor.accountId).toBe(id);
    expect(anchor.balancePaise).toBe(5_000_000);
    expect(anchor.source).toBe("manual");
    expect(yearMonthInIst(anchor.at.toDate())).toBe("2026-11");
    // Stored at the first instant of the month, not the day typed.
    expect(anchor.at.toDate().toISOString()).toBe("2026-10-31T18:30:00.000Z");

    let account = await collections.accounts().doc(id).get();
    expect(account.data()?.openingBalancePaise).toBe(5_000_000);

    // Saving the account again without a balance keeps the anchor.
    await accountActions.saveAccountAction(idleForm, form(bankFields({ id, name: "HDFC renamed" })));
    account = await collections.accounts().doc(id).get();
    expect(account.data()?.openingBalancePaise).toBe(5_000_000);
    expect((await collections.balanceAnchors().get()).size).toBe(1);
  });

  test("a November anchor plus a November debit reads anchor − debit today", async () => {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();
    await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "50000", openingBalanceAt: "2026-11-01" })),
    );

    await createTxn(
      {
        amountPaise: 200_000,
        direction: "debit",
        categoryId: "groceries",
        accountId: id,
        occurredAt: new Date("2026-11-10T10:00:00Z"),
        paymentMode: "upi",
        merchantRaw: "BigBasket",
        last4: null,
        referenceId: null,
        notes: null,
      },
      "owner@example.com",
      false,
    );

    const balance = (await loadBalances()).get(id);
    expect(balance?.needsAnchor).toBe(false);
    expect(balance?.balancePaise).toBe(4_800_000);
    expect(balance?.monthsCovered).toBeGreaterThanOrEqual(2);
    // 1 November is 35 days before early December: fresh enough not to nag.
    expect(balance?.isStale).toBe(false);
  });

  test("an anchor older than 45 days is marked stale", async () => {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();
    await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "50000", openingBalanceAt: "2026-09-01" })),
    );

    const balance = (await loadBalances()).get(id);
    expect(balance?.balancePaise).toBe(5_000_000);
    expect(balance?.isStale).toBe(true);
    expect(balance?.monthsCovered).toBeGreaterThanOrEqual(4);
  });

  test("a credit card's outstanding is stored negative and renders as owed", async () => {
    await accountActions.saveAccountAction(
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
        openingBalanceAt: "2026-12-01",
      }),
    );
    const id = await onlyAccountId();

    const anchor = (await collections.balanceAnchors().get()).docs[0]?.data();
    expect(anchor?.balancePaise).toBe(-1_240_000);

    const balance = (await loadBalances()).get(id);
    expect(balance?.balancePaise).toBe(-1_240_000);
    expect(balance?.anchorSource).toBe("manual");
  });

  test("an account with no anchor reports no balance, never zero", async () => {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();

    const balance = (await loadBalances()).get(id);
    expect(balance?.needsAnchor).toBe(true);
    expect(balance?.balancePaise).toBeNull();
    expect(await collections.balanceAnchors().get().then((snapshot) => snapshot.size)).toBe(0);
  });
});
