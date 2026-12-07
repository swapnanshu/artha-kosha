import "./env";

import { beforeEach, describe, expect, mock, test } from "bun:test";
import { collections } from "@/lib/firestore/collections";
import { createTxn, softDeleteTxn } from "@/lib/firestore/txnWrite";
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
const balanceActions = await import("@/app/actions/balance");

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

function monthStartInput(): string {
  return `${yearMonthInIst(new Date())}-01`;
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

  test("an anchor plus three months of movements reads anchor + their sum", async () => {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();
    await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "100000", openingBalanceAt: "2026-09-01" })),
    );

    const rows: Array<[number, "debit" | "credit", string]> = [
      [100_000, "debit", "2026-09-15T10:00:00Z"],
      [200_000, "debit", "2026-10-15T10:00:00Z"],
      [500_000, "credit", "2026-11-15T10:00:00Z"],
    ];
    for (const [amountPaise, direction, occurredAt] of rows) {
      await createTxn(
        {
          amountPaise,
          direction,
          categoryId: direction === "credit" ? "salary" : "groceries",
          accountId: id,
          occurredAt: new Date(occurredAt),
          paymentMode: "upi",
          merchantRaw: null,
          last4: null,
          referenceId: null,
          notes: null,
        },
        "owner@example.com",
        false,
      );
    }

    // ₹1,00,000 − ₹1,000 − ₹2,000 + ₹5,000 = ₹1,02,000
    expect((await loadBalances()).get(id)?.balancePaise).toBe(10_200_000);
  });

  test("soft deleting a row pulls exactly its movement out of the balance", async () => {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();
    await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "50000", openingBalanceAt: monthStartInput() })),
    );

    const txnId = await createTxn(
      {
        amountPaise: 200_000,
        direction: "debit",
        categoryId: "groceries",
        accountId: id,
        occurredAt: new Date(),
        paymentMode: "upi",
        merchantRaw: "BigBasket",
        last4: null,
        referenceId: null,
        notes: null,
      },
      "owner@example.com",
      false,
    );
    expect((await loadBalances()).get(id)?.balancePaise).toBe(4_800_000);

    await softDeleteTxn(txnId, "owner@example.com");
    expect((await loadBalances()).get(id)?.balancePaise).toBe(5_000_000);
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

describe("reconcile", () => {
  async function anchoredBank(): Promise<string> {
    await accountActions.saveAccountAction(idleForm, form(bankFields()));
    const id = await onlyAccountId();
    await accountActions.saveAccountAction(
      idleForm,
      form(bankFields({ id, openingBalance: "10000", openingBalanceAt: monthStartInput() })),
    );
    return id;
  }

  function reconcile(entries: Record<string, string>) {
    return balanceActions.reconcileBalanceAction(idleForm, form(entries));
  }

  test("an observed balance becomes an anchor that undoes the month's movement", async () => {
    const id = await anchoredBank();

    await createTxn(
      {
        amountPaise: 200_000,
        direction: "debit",
        categoryId: "groceries",
        accountId: id,
        occurredAt: new Date(),
        paymentMode: "upi",
        merchantRaw: "BigBasket",
        last4: null,
        referenceId: null,
        notes: null,
      },
      "owner@example.com",
      false,
    );
    expect((await loadBalances()).get(id)?.balancePaise).toBe(800_000);

    const result = await reconcile({ accountId: id, observed: "9000", note: "Bank app" });
    expect(result.status).toBe("ok");

    const anchors = await collections.balanceAnchors().get();
    expect(anchors.size).toBe(2);
    const latest = anchors.docs
      .map((doc) => doc.data())
      .sort((a, b) => {
        const byAt = b.at.toMillis() - a.at.toMillis();
        if (byAt !== 0) return byAt;
        return (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0);
      })[0]!;
    // 9,000 observed + 2,000 of recorded debit = an 11,000 month-start anchor.
    expect(latest.balancePaise).toBe(1_100_000);
    expect(latest.note).toBe("Bank app");

    const balance = (await loadBalances()).get(id);
    expect(balance?.balancePaise).toBe(900_000);
    expect(balance?.needsAnchor).toBe(false);

    const account = await collections.accounts().doc(id).get();
    expect(account.data()?.openingBalancePaise).toBe(1_100_000);

    const audits = await collections.audit().where("action", "==", "balance.reconcile").get();
    expect(audits.size).toBe(1);
    const audit = audits.docs[0]!.data();
    expect(audit.actor).toBe("owner@example.com");
    expect(audit.after?.observedPaise).toBe(900_000);
    expect(audit.after?.adjustedForPaise).toBe(-200_000);
    // 8,000 in the ledger against 9,000 at the bank: the gap is recorded.
    expect(audit.after?.gapPaise).toBe(-100_000);
  });

  test("reconciling twice to the same amount leaves the same balance", async () => {
    const id = await anchoredBank();

    await reconcile({ accountId: id, observed: "9000" });
    const first = (await loadBalances()).get(id)?.balancePaise;
    await reconcile({ accountId: id, observed: "9000" });
    const second = (await loadBalances()).get(id)?.balancePaise;

    expect(first).toBe(900_000);
    expect(second).toBe(900_000);
  });

  test("a card's outstanding is negated, and the balance reads as owed", async () => {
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
      }),
    );
    const id = await onlyAccountId();

    const result = await reconcile({ accountId: id, observed: "12400" });
    expect(result.status).toBe("ok");

    const latest = (await collections.balanceAnchors().get()).docs[0]!.data();
    expect(latest.balancePaise).toBe(-1_240_000);
    expect((await loadBalances()).get(id)?.balancePaise).toBe(-1_240_000);
    expect((await collections.accounts().doc(id).get()).data()?.openingBalancePaise).toBe(-1_240_000);
  });

  test("an amount that is not a positive number is refused without a write", async () => {
    const id = await anchoredBank();
    const anchorsBefore = (await collections.balanceAnchors().get()).size;

    const result = await reconcile({ accountId: id, observed: "not money" });
    expect(result.status).toBe("error");
    expect((await collections.balanceAnchors().get()).size).toBe(anchorsBefore);
  });
});
