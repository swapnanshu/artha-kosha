/**
 * Credit-card maths: utilisation and the due countdown.
 *
 * Pure and IST-only so a unit test can pin it. `daysToDue` counts to the next
 * occurrence of the due day (0 today, 30 or 31 the day after); `overdueDays`
 * measures how late the bill that follows the current statement is, which is a
 * different question and must not be folded into a negative countdown.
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

/** Whole IST days to the next due day: 0 on the day, 1–31 otherwise. */
export function daysToDue(dueDay: number | null, now: Date = new Date()): number | null {
  if (dueDay === null) return null;

  const { year, month, day } = istDayParts(now);
  const today = istDate(year, month, day);
  let due = istDate(year, month, dueDay);
  if (due.getTime() < today.getTime()) {
    due = month === 12 ? istDate(year + 1, 1, dueDay) : istDate(year, month + 1, dueDay);
  }
  return Math.round((due.getTime() - today.getTime()) / DAY_MS);
}

/**
 * Days the bill raised by the statement at `cycleStart` is past its due date.
 * Null until that date passes, so a card is never called overdue early.
 */
export function overdueDays(
  dueDay: number | null,
  cycleStart: Date,
  now: Date = new Date(),
): number | null {
  if (dueDay === null) return null;

  const start = istDayParts(cycleStart);
  let due = istDate(start.year, start.month, dueDay);
  if (due.getTime() < cycleStart.getTime()) {
    due = start.month === 12 ? istDate(start.year + 1, 1, dueDay) : istDate(start.year, start.month + 1, dueDay);
  }

  const todayParts = istDayParts(now);
  const today = istDate(todayParts.year, todayParts.month, todayParts.day);
  const days = Math.round((today.getTime() - due.getTime()) / DAY_MS);
  return days > 0 ? days : null;
}

/** "Due today" / "Due in 6 days" / "Overdue by 2 days"; null when unknown. */
export function dueText(days: number | null, overdue: number | null): string | null {
  if (overdue !== null && overdue > 0) return `Overdue by ${overdue} ${overdue === 1 ? "day" : "days"}`;
  if (days === null) return null;
  if (days === 0) return "Due today";
  return `Due in ${days} ${days === 1 ? "day" : "days"}`;
}
