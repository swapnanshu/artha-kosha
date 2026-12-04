import "server-only";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { daysToDue, unpaidBillDays, utilisationBasisPoints } from "@/lib/card-metrics";
import { currentCardCycle, istDate, istDayParts, yearMonthInIst } from "@/lib/dates";
import type { Account, Txn } from "@/lib/types";

export interface AccountWithSpend extends Account {
  id: string;
  cycle: string;
  cycleSpendPaise: number;
  /** Spend on the previous statement: the bill this cycle has to settle. */
  billPaise: number;
  /** spend ÷ limit × 10 000; null when the account has no usable limit. */
  utilisationBasisPoints: number | null;
  /** Whole IST days to the next due day; 0 on the day. */
  daysToDue: number | null;
  /** Days a bill the ledger can see is past due; null when there is none. */
  overdueDays: number | null;
}

interface Window {
  start: Date;
  end: Date;
}

const cycleDayFormatter = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
});

/** 'Cycle 26 Nov – 25 Dec': the window ends where the next statement starts. */
function cycleLabel(window: Window): string {
  const end = new Date(window.end.getTime() - 24 * 60 * 60 * 1000);
  return `Cycle ${cycleDayFormatter.format(window.start)} – ${cycleDayFormatter.format(end)}`;
}

function within(txn: Txn, window: Window): boolean {
  const at = txn.occurredAt.toDate();
  return at >= window.start && at < window.end;
}

export async function listAccountsWithSpend(): Promise<AccountWithSpend[]> {
  const now = new Date();
  const snapshot = await collections.accounts().orderBy("name", "asc").get();
  const accounts = snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));

  const month = yearMonthInIst(now);
  const today = istDayParts(now);
  const monthStart = istDate(today.year, today.month, 1);

  // One card's current cycle spans two calendar months and its previous cycle
  // supplies the bill, so the read starts at the oldest of them. A range plus
  // an equality on another field would need a composite index: range by date
  // once and match the account here instead, which also stops every card from
  // reading the same rows again.
  const cycles = new Map<string, { window: Window; previous: Window }>();
  let fetchStart = monthStart;
  for (const account of accounts) {
    if (account.kind !== "credit_card" || !account.statementDay) continue;
    const window = currentCardCycle(account.statementDay, now);
    const previous = currentCardCycle(account.statementDay, new Date(window.start.getTime() - 1));
    cycles.set(account.id, { window, previous });
    if (previous.start < fetchStart) fetchStart = previous.start;
  }

  const rows = await collections
    .txn()
    .where("occurredAt", ">=", Timestamp.fromDate(fetchStart))
    .limit(5000)
    .get();
  const txns = rows.docs.map((doc) => doc.data()).filter((txn) => !txn.deletedAt);

  return accounts.map((account) => {
    const cycle = cycles.get(account.id);
    let spent = 0;
    let bill = 0;
    let credits = 0;

    for (const txn of txns) {
      if (txn.accountId !== account.id) continue;

      if (cycle && within(txn, cycle.window)) {
        // A credit is either the bill being settled or a refund; both count
        // towards the bill, and neither is spend.
        if (txn.direction === "credit") credits += txn.amountPaise;
        else if (!txn.isInternalTransfer) spent += txn.amountPaise;
        continue;
      }

      if (cycle && within(txn, cycle.previous)) {
        if (txn.direction === "debit" && !txn.isInternalTransfer) bill += txn.amountPaise;
        continue;
      }

      // A card without a statement day, and every non-card account, reports
      // the calendar month instead.
      if (!cycle && txn.yearMonth === month) {
        if (txn.direction === "debit" && !txn.isInternalTransfer) spent += txn.amountPaise;
      }
    }

    return {
      ...account,
      cycle: cycle ? cycleLabel(cycle.window) : "This month",
      cycleSpendPaise: spent,
      billPaise: bill,
      utilisationBasisPoints:
        account.kind === "credit_card" ? utilisationBasisPoints(spent, account.creditLimitPaise) : null,
      daysToDue: account.kind === "credit_card" ? daysToDue(account.dueDay, now) : null,
      overdueDays: cycle
        ? unpaidBillDays({
            dueDay: account.dueDay,
            cycleStart: cycle.window.start,
            billPaise: bill,
            creditsPaise: credits,
            now,
          })
        : null,
    };
  });
}
