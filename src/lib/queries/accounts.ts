import "server-only";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { daysToDue, overdueDays, utilisationBasisPoints } from "@/lib/card-metrics";
import { currentCardCycle, yearMonthInIst } from "@/lib/dates";
import type { Account } from "@/lib/types";

export interface AccountWithSpend extends Account {
  id: string;
  cycle: string;
  cycleSpendPaise: number;
  /** spend ÷ limit × 10 000; null when the account has no usable limit. */
  utilisationBasisPoints: number | null;
  /** Whole IST days to the next due day; 0 on the day. */
  daysToDue: number | null;
  /** Days the last bill is past due, when no payment is recorded in the cycle. */
  overdueDays: number | null;
}

interface CycleSpend {
  cycle: string;
  paise: number;
  window: { start: Date; end: Date } | null;
  billPaid: boolean;
}

async function spendThisCycle(account: Account & { id: string }, now: Date): Promise<CycleSpend> {
  const month = yearMonthInIst(now);
  const window =
    account.kind === "credit_card" && account.statementDay
      ? currentCardCycle(account.statementDay, now)
      : null;

  // A statement cycle spans two calendar months, so it ranges over
  // `occurredAt`, and a range plus an equality on another field needs its own
  // composite index. One card's month is a few hundred rows: range by date and
  // match the account here instead, which needs no index at all.
  const snapshot = window
    ? await collections
        .txn()
        .where("occurredAt", ">=", Timestamp.fromDate(window.start))
        .where("occurredAt", "<", Timestamp.fromDate(window.end))
        .limit(2000)
        .get()
    : await collections.txn().where("yearMonth", "==", month).where("accountId", "==", account.id).get();

  let paise = 0;
  let billPaid = false;
  for (const doc of snapshot.docs) {
    const txn = doc.data();
    if (txn.accountId !== account.id) continue;
    if (txn.deletedAt) continue;

    // A bill settled into this account arrives as a credit, or as a paired
    // internal transfer. A refund is also a credit, so the flag errs towards
    // "paid" rather than calling a settled card overdue.
    if (
      account.kind === "credit_card" &&
      (txn.direction === "credit" || txn.isInternalTransfer || txn.categoryId === "card-bill")
    ) {
      billPaid = true;
    }

    if (txn.isInternalTransfer) continue;
    if (txn.direction !== "debit") continue;
    paise += txn.amountPaise;
  }

  const cycle = window
    ? (() => {
        const fmt = new Intl.DateTimeFormat("en-IN", {
          timeZone: "Asia/Kolkata",
          day: "2-digit",
          month: "short",
        });
        const end = new Date(window.end.getTime() - 24 * 60 * 60 * 1000);
        return `Cycle ${fmt.format(window.start)} – ${fmt.format(end)}`;
      })()
    : "This month";

  return { cycle, paise, window, billPaid };
}

export async function listAccountsWithSpend(): Promise<AccountWithSpend[]> {
  const now = new Date();
  const snapshot = await collections.accounts().orderBy("name", "asc").get();
  const accounts = snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));

  const spend = await Promise.all(accounts.map((account) => spendThisCycle(account, now)));

  return accounts.map((account, index) => {
    const cycle = spend[index];
    const card = account.kind === "credit_card";
    const spent = cycle?.paise ?? 0;

    return {
      ...account,
      cycle: cycle?.cycle ?? "This month",
      cycleSpendPaise: spent,
      utilisationBasisPoints: card ? utilisationBasisPoints(spent, account.creditLimitPaise) : null,
      daysToDue: card ? daysToDue(account.dueDay, now) : null,
      // An overdue bill is only known for a card whose cycle window we read;
      // anything else reports nothing rather than guessing.
      overdueDays:
        card && cycle?.window && !cycle.billPaid
          ? overdueDays(account.dueDay, cycle.window.start, now)
          : null,
    };
  });
}
