/**
 * Credit-card maths: utilisation and the due countdown.
 *
 * Pure and IST-only so a unit test can pin it. `billDueInDays` counts to the
 * due date of the statement that opened the cycle, never to the next calendar
 * occurrence of the due day: two cards sharing a due day are not due together.
 * `overdueDays` measures how late that same bill is, which is a different
 * question and must not be folded into a negative countdown. Neither is a claim
 * about a bank's bill: `unpaidBillDays` refuses to call a card late unless the
 * ledger shows both a bill and no matching payment.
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
 * A card is never billed due a few days after its statement: issuers allow
 * roughly a fortnight or more. When the due day falls inside this window it
 * belongs to the following month — a statement on the 15th with a due day of
 * 20 is due on the 20th of the next month, not five days later.
 */
export const MIN_STATEMENT_GRACE_DAYS = 10;

/** The date the statement raised on `statementDate` must be paid by. */
export function statementDueDate(dueDay: number, statementDate: Date): Date {
  const start = istDayParts(statementDate);
  let year = start.year;
  let month = start.month;
  let due = istDate(year, month, dueDay);
  while (due.getTime() - statementDate.getTime() < MIN_STATEMENT_GRACE_DAYS * DAY_MS) {
    if (month === 12) {
      year += 1;
      month = 1;
    } else {
      month += 1;
    }
    due = istDate(year, month, dueDay);
  }
  return due;
}

/**
 * Whole IST days from today to the due date of the statement raised at
 * `cycleStart`: 0 on the day, negative once it has passed, null without a due
 * day.
 *
 * The statement decides what is due, not the calendar. Counting to the next
 * `dueDay` says "Due in 16 days" for every card that shares a due day, even
 * where that cycle's statement is already settled or its due date is behind us.
 */
export function billDueInDays(
  dueDay: number | null,
  cycleStart: Date,
  now: Date = new Date(),
): number | null {
  if (dueDay === null) return null;

  const { year, month, day } = istDayParts(now);
  const today = istDate(year, month, day);
  const due = statementDueDate(dueDay, cycleStart);
  return Math.round((due.getTime() - today.getTime()) / DAY_MS);
}

/**
 * Days the bill raised by the statement at `cycleStart` is past its due date.
 * Null until that date passes, so a card is never called late early.
 */
export function overdueDays(
  dueDay: number | null,
  cycleStart: Date,
  now: Date = new Date(),
): number | null {
  if (dueDay === null) return null;

  const due = statementDueDate(dueDay, cycleStart);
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
  dueDay: number | null;
  cycleStart: Date;
  billPaise: number;
  creditsPaise: number;
  now?: Date;
}): number | null {
  if (input.billPaise <= 0) return null;
  if (input.creditsPaise * 2 >= input.billPaise) return null;
  return overdueDays(input.dueDay, input.cycleStart, input.now);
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
