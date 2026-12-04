/**
 * Card-bill payments that arrive with no card identity.
 *
 * A bill paid through an aggregator shows up in the bank account as
 * "SAVESAGE SOLUTIONS" and nothing else: no card, no statement, and often no
 * card-side credit alert either. Nothing in this module guesses which card a
 * payment belongs to; it only recognises that a debit *is* a bill payment and
 * keeps the cycle key that ties a payment to the statement it settles.
 */
import { statementDueDate } from "@/lib/card-metrics";
import { currentCardCycle, istDayParts } from "@/lib/dates";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Structural category a settled bill's bank row moves to; ingest uses the same id. */
export const CARD_BILL_CATEGORY = "card-bill";

/**
 * An aggregator has this long to settle after the due date it was paid against.
 * Paying on time but landing late must not push a payment out of its cycle.
 */
export const SETTLEMENT_GRACE_DAYS = 7;

/**
 * Channels that carry money only to a card issuer. The same name also appears
 * as a charge *on* a card (a convenience fee), so a caller must only test
 * debits on accounts that are not cards.
 *
 * Plain spaces instead of `\s`: these descriptors are printed with single
 * spaces, and a pattern that needs escaping is a pattern that breaks quietly.
 */
const BILL_CHANNELS: RegExp[] = [
  /savesage/i,
  // 'CRED' on its own, never 'Credenza' or 'credit'.
  /(^|[^a-z])cred([^a-z]|$)/i,
  /billpay/i,
  /bill *pay/i,
  /billdesk/i,
  /bbps/i,
  /credit *card *(bill *)?pay/i,
  /cc *bill/i,
  /card *bill *pay/i,
];

export function isCardBillChannel(merchantRaw: string | null | undefined): boolean {
  if (!merchantRaw) return false;
  return BILL_CHANNELS.some((pattern) => pattern.test(merchantRaw));
}

/** '2026-11-15': the statement date that opened a cycle, in IST. */
export function cardCycleKey(date: Date): string {
  const { year, month, day } = istDayParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * The statement a payment made on `paidOn` settles. A bill is paid after the
 * statement that raised it, so the payment's own cycle is the one it clears.
 */
export function cycleKeyForPayment(
  statementDay: number,
  paidOn: Date,
): { start: Date; key: string } {
  const cycle = currentCardCycle(statementDay, paidOn);
  return { start: cycle.start, key: cardCycleKey(cycle.start) };
}

/** From the statement date to a little past the due date: when a bill is paid. */
export function paymentWindow(
  statementDay: number,
  cycleStart: Date,
): { start: Date; end: Date } {
  const due = statementDueDate(statementDay, cycleStart);
  return { start: cycleStart, end: new Date(due.getTime() + SETTLEMENT_GRACE_DAYS * DAY_MS) };
}

/**
 * A recorded payment clears the cycle unless the ledger can prove it fell
 * short of a bill it could see. A partial amount is reported, never rounded up
 * to "paid": a minimum-due payment is not a settled bill.
 */
export function settles(paidPaise: number, billPaise: number): boolean {
  if (paidPaise <= 0) return false;
  if (billPaise <= 0) return true;
  return paidPaise >= billPaise;
}
