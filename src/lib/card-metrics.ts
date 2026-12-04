/**
 * Credit-card maths: utilisation and the due countdown.
 *
 * Pure and IST-only so a unit test can pin it. A card's `paymentDays` is the
 * number of days its issuer allows after the statement — a statement on the 3rd
 * with 20 days to pay is due on the 23rd — never a day of the month. Everything
 * here is anchored to the statement that raised the bill, so two cards sharing
 * a due date are not treated as due together. `overdueDays` measures how late
 * that same bill is, which is a different question and must not be folded into
 * a negative countdown. Neither is a claim about a bank's bill:
 * `unpaidBillDays` refuses to call a card late unless the ledger shows both a
 * bill and no matching payment.
 */
import { istDate, istDayParts } from "@/lib/dates";

const DAY_MS = 24 * 60 * 60 * 1000;

/** spend ÷ limit × 10 000, rounded to an integer. Null when no usable limit. */
export function utilisationBasisPoints(
  spendPaise: number,
  limitPaise: number | null,
): number | null {
  if (limitPaise === null || limitPaise <= 0) return null;
  return Math.round((spendPaise * 10_000) / limitPaise);
}

export type UtilisationBand = "neutral" | "primary" | "warning" | "destructive";

/** < 30% neutral · 30–70% primary · > 70% warning · ≥ 90% destructive. */
export function utilisationBand(basisPoints: number): UtilisationBand {
  if (basisPoints >= 9_000) return "destructive";
  if (basisPoints > 7_000) return "warning";
  if (basisPoints >= 3_000) return "primary";
  return "neutral";
}

/**
 * The date the statement raised on `statementDate` must be paid by: the
 * statement date plus the days the issuer allows. A statement on 3 Dec with 20
 * days to pay is due 23 Dec — `paymentDays` is a length, so it can never be
 * read as "the 20th". IST has no DST, so whole days on a midnight-IST instant
 * always land on midnight IST and a day count stays exact.
 */
export function statementDueDate(paymentDays: number, statementDate: Date): Date {
  const days = Number.isFinite(paymentDays) ? Math.max(1, Math.round(paymentDays)) : 1;
  return new Date(statementDate.getTime() + days * DAY_MS);
}

/**
 * Whole IST days from today to the due date of the statement raised at
 * `cycleStart`: 0 on the day, negative once it has passed, null without a
 * payment window.
 */
export function billDueInDays(
  paymentDays: number | null,
  cycleStart: Date,
  now: Date = new Date(),
): number | null {
  if (paymentDays === null) return null;

  const { year, month, day } = istDayParts(now);
  const today = istDate(year, month, day);
  const due = statementDueDate(paymentDays, cycleStart);
  return Math.round((due.getTime() - today.getTime()) / DAY_MS);
}

/**
 * Days the bill raised by the statement at `cycleStart` is past its due date.
 * Null until that date passes, so a card is never called late early.
 */
export function overdueDays(
  paymentDays: number | null,
  cycleStart: Date,
  now: Date = new Date(),
): number | null {
  if (paymentDays === null) return null;

  const due = statementDueDate(paymentDays, cycleStart);
  const todayParts = istDayParts(now);
  const today = istDate(todayParts.year, todayParts.month, todayParts.day);
  const days = Math.round((today.getTime() - due.getTime()) / DAY_MS);
  return days > 0 ? days : null;
}

/**
 * How late a bill really is, which needs evidence of one. `billPaise` is the
 * previous statement's spend and `creditsPaise` everything paid back into the
 * card since that statement. No recorded spend means nothing was billed, so
 * silence beats a guess; half the bill paid is a minimum-due payment or a
 * refund, not a missed bill.
 */
export function unpaidBillDays(input: {
  paymentDays: number | null;
  cycleStart: Date;
  billPaise: number;
  creditsPaise: number;
  now?: Date;
}): number | null {
  if (input.billPaise <= 0) return null;
  if (input.creditsPaise * 2 >= input.billPaise) return null;
  return overdueDays(input.paymentDays, input.cycleStart, input.now);
}

/** "Due today" / "Due in 6 days" / "Overdue by 2 days · no payment recorded". */
export function dueText(days: number | null, overdue: number | null): string | null {
  if (overdue !== null && overdue > 0) {
    return `Overdue by ${overdue} ${overdue === 1 ? "day" : "days"} · no payment recorded`;
  }
  // A passed due date is only news when the ledger has a bill to report as
  // late; a negative countdown on its own would invent a debt.
  if (days === null || days < 0) return null;
  if (days === 0) return "Due today";
  return `Due in ${days} ${days === 1 ? "day" : "days"}`;
}
