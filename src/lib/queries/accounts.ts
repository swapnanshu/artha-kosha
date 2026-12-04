import "server-only";
import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import {
  billDueInDays,
  statementDueDate,
  unpaidBillDays,
  utilisationBasisPoints,
} from "@/lib/card-metrics";
import { cardCycleKey, isCardBillChannel, settles } from "@/lib/card-payments";
import { currentCardCycle, istDate, istDayParts, yearMonthInIst } from "@/lib/dates";
import type { Account, CardPayment, Txn } from "@/lib/types";

export interface AccountWithSpend extends Account {
  id: string;
  cycle: string;
  cycleSpendPaise: number;
  /** Spend on the previous statement: the bill this cycle has to settle. */
  billPaise: number;
  /** spend ÷ limit × 10 000; null when the account has no usable limit. */
  utilisationBasisPoints: number | null;
  /**
   * Whole IST days to the current statement's due date; null when the ledger
   * sees no bill, a bill payment is recorded, or that date has passed.
   */
  daysToDue: number | null;
  /** Days a bill the ledger can see is past due; null when there is none. */
  overdueDays: number | null;
  /** The bill payment recorded against this cycle, from either side. */
  paidPaise: number;
  paidOn: Date | null;
  /** 'SBI ••6035': the account the payment left from. */
  paidFrom: string | null;
  /** The recorded payment covers the bill, so there is nothing to chase. */
  isSettled: boolean;
  /**
   * The billed statement has closed (its cycle ended on the statement date)
   * and nothing is recorded against it yet. Informational, not an error: the
   * card may simply have been paid in a way no alert reached.
   */
  hasOpenStatement: boolean;
  /** This cycle's statement date, 'YYYY-MM-DD', for clearing a wrong link. */
  cycleStart: string | null;
  /** The date the current statement must be paid by; null without a card window. */
  dueDate: Date | null;
}

/** A bank debit that went to a card issuer but names no card. */
export interface UnassignedCardPayment {
  txnId: string;
  occurredAt: Date;
  amountPaise: number;
  merchantRaw: string | null;
  accountName: string;
  accountLast4: string | null;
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
  const accountsById = new Map(accounts.map((account) => [account.id, account]));

  const month = yearMonthInIst(now);
  const today = istDayParts(now);
  const monthStart = istDate(today.year, today.month, 1);

  // One card's current cycle spans two calendar months and its previous cycle
  // supplies the bill, so the read starts at the oldest of them. A range plus
  // an equality on another field would need a composite index: range by date
  // once and match the account here instead, which also stops every card from
  // reading the same rows again.
  const cycles = new Map<string, { window: Window; previous: Window; key: string }>();
  let fetchStart = monthStart;
  for (const account of accounts) {
    if (account.kind !== "credit_card" || !account.statementDay) continue;
    const window = currentCardCycle(account.statementDay, now);
    const previous = currentCardCycle(account.statementDay, new Date(window.start.getTime() - 1));
    cycles.set(account.id, { window, previous, key: cardCycleKey(window.start) });
    if (previous.start < fetchStart) fetchStart = previous.start;
  }

  // One point read per card for its recorded bill payment: a query would need
  // the very composite index the ledger must not depend on, and there is at
  // most one payment per cycle by construction.
  const linkRefs = Array.from(cycles.entries()).map(([accountId, cycle]) =>
    collections.cardPayments().doc(`${accountId}_${cycle.key}`),
  );

  const [rows, links] = await Promise.all([
    collections.txn().where("occurredAt", ">=", Timestamp.fromDate(fetchStart)).limit(5000).get(),
    linkRefs.length > 0
      ? collections.cardPayments().firestore.getAll(...linkRefs)
      : Promise.resolve([]),
  ]);
  const txns = rows.docs
    .map((doc) => ({ ...doc.data(), id: doc.id }))
    .filter((txn) => !txn.deletedAt);
  const txnById = new Map(txns.map((txn) => [txn.id, txn]));
  const linksById = new Map(
    links.filter((doc) => doc.exists).map((doc) => [doc.id, doc.data() as CardPayment]),
  );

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

    // A bill paid through an aggregator is recorded on the bank side, because
    // the card's own credit alert often never arrives. It counts as payment
    // towards the bill, which is what stops a settled card reading as late.
    const link = cycle ? linksById.get(`${account.id}_${cycle.key}`) : undefined;
    const paidPaise = link?.amountPaise ?? 0;
    const paidTxn = link?.paymentTxnId ? txnById.get(link.paymentTxnId) : undefined;
    const payer = paidTxn?.accountId ? accountsById.get(paidTxn.accountId) : undefined;

    // A payment found against this statement ends the countdown, whichever
    // side of the ledger it landed on: there is nothing left to chase. A card-
    // side credit only counts when it can be the whole bill, so a small refund
    // does not hide a due date that is still coming.
    const hasBillPayment = paidPaise > 0 || (bill > 0 && credits * 2 >= bill);
    // The countdown belongs to a statement the ledger can see: a card the
    // statement billed nothing has nothing to pay, so it says nothing rather
    // than repeating a date for every card that shares a due day.
    const dueDays =
      account.kind === "credit_card" &&
      account.paymentDays !== null &&
      cycle !== undefined &&
      bill > 0 &&
      !hasBillPayment
        ? billDueInDays(account.paymentDays, cycle.window.start, now)
        : null;
    const dueDate =
      account.kind === "credit_card" && account.paymentDays !== null && cycle
        ? statementDueDate(account.paymentDays, cycle.window.start)
        : null;

    return {
      ...account,
      cycle: cycle ? cycleLabel(cycle.window) : "This month",
      cycleSpendPaise: spent,
      billPaise: bill,
      utilisationBasisPoints:
        account.kind === "credit_card"
          ? utilisationBasisPoints(spent, account.creditLimitPaise)
          : null,
      daysToDue: dueDays !== null && dueDays >= 0 ? dueDays : null,
      overdueDays: cycle
        ? unpaidBillDays({
            paymentDays: account.paymentDays,
            cycleStart: cycle.window.start,
            billPaise: bill,
            creditsPaise: credits + paidPaise,
            now,
          })
        : null,
      paidPaise,
      paidOn: link ? link.paidOn.toDate() : null,
      paidFrom: payer ? `${payer.name}${payer.last4 ? ` ••${payer.last4}` : ""}` : null,
      isSettled: link ? settles(paidPaise, bill) : false,
      hasOpenStatement:
        cycle !== undefined && bill > 0 && cycle.window.start <= now && paidPaise === 0 && credits * 2 < bill,
      cycleStart: cycle ? cycle.key : null,
      dueDate,
    };
  });
}

const QUEUE_DAYS = 120;
/** A queue longer than this is a backlog to fix, not a list to render. */
const QUEUE_LIMIT = 300;

/**
 * Bank debits that went to a card issuer through an aggregator, from an account
 * that is not a card, and that no statement has claimed yet.
 *
 * The message names no card, so the queue asks rather than guesses: a wrong
 * guess would clear a card that is genuinely unpaid, which is the mistake this
 * whole path exists to avoid. A debit that already paired with a card-side
 * credit is a transfer and never appears here.
 */
export async function listUnassignedCardPayments(
  accounts: AccountWithSpend[],
  now: Date = new Date(),
): Promise<UnassignedCardPayment[]> {
  const cards = accounts.filter((account) => account.kind === "credit_card" && account.isActive);
  if (cards.length === 0) return [];

  const since = new Date(now.getTime() - QUEUE_DAYS * 24 * 60 * 60 * 1000);
  const snapshot = await collections
    .txn()
    .where("occurredAt", ">=", Timestamp.fromDate(since))
    .limit(QUEUE_LIMIT)
    .get();
  const byId = new Map(accounts.map((account) => [account.id, account]));

  return snapshot.docs
    .map((doc) => ({ ...doc.data(), id: doc.id }))
    .filter((txn) => {
      if (txn.deletedAt || txn.direction !== "debit" || txn.isInternalTransfer) return false;
      if (!txn.accountId) return false;
      const payer = byId.get(txn.accountId);
      // A convenience fee charged *on* a card carries the same name as the
      // channel; only a bank-side debit is money moving towards an issuer.
      if (!payer || payer.kind === "credit_card") return false;
      return isCardBillChannel(txn.merchantRaw);
    })
    .sort((a, b) => b.occurredAt.toMillis() - a.occurredAt.toMillis())
    .map((txn) => {
      const payer = byId.get(txn.accountId ?? "");
      return {
        txnId: txn.id,
        occurredAt: txn.occurredAt.toDate(),
        amountPaise: txn.amountPaise,
        merchantRaw: txn.merchantRaw,
        accountName: payer?.name ?? "Unknown account",
        accountLast4: payer?.last4 ?? null,
      };
    });
}
