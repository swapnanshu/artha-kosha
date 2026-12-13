import type { Direction, PaymentMode, RecurringDebit } from "@/lib/types";

/**
 * A standing NACH mandate looks like any other bank alert: "has a debit by NACH
 * of Rs 56,259.00 to A/c XX...." names no payee and no purpose, so no keyword
 * can tell the home-loan EMI from an insurance premium. The owner stores the
 * mandate once (label, category, expected amount, debit day, sender) and every
 * later debit is matched against it.
 *
 * The amount is never exact: a floating home-loan rate moves the EMI, and the
 * premium can be revised. `tolerancePercent` is the window, and `ingest` adopts
 * the amount of each match so next month's figure is the current one.
 */
export type RecurringRule = RecurringDebit & { id: string };

export interface RecurringCandidate {
  amountPaise: number | null;
  direction: Direction | null;
  paymentMode: PaymentMode;
  merchantRaw: string | null;
}

/**
 * The identity of a sender, used both for ignoring and for matching. A bank
 * alert's From header is "CBS Alerts <cbsalerts.sbi@alerts.sbi.bank.in>"; the
 * mailbox is the stable part, so it is the key.
 */
export function senderKey(from: string | null): string | null {
  const value = (from ?? "").trim().toLowerCase();
  if (!value) return null;
  const email = value.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/);
  if (email?.[0]) return email[0].slice(0, 120);
  return value.slice(0, 120);
}

/**
 * The keys a sender is looked up under. The exact mailbox always, and a
 * `local@*` key when the owner muted a mailbox name at every domain: offers@
 * mail arrives from a new shop each week, so one key must cover them all.
 */
export function ignoredSenderKeys(from: string | null): string[] {
  const key = senderKey(from);
  if (!key) return [];
  const at = key.lastIndexOf("@");
  if (at < 1) return [key];
  return [key, `${key.slice(0, at)}@*`];
}

/** The IST calendar day of an instant, never the server's local day. */
export function istDayOfMonth(date: Date): number {
  return new Date(date.getTime() + 5.5 * 60 * 60 * 1000).getUTCDate();
}

/** A debit day near the end of a month is near the start of the next one. */
function withinDays(actual: number, expected: number, tolerance: number): boolean {
  const direct = Math.abs(actual - expected);
  return Math.min(direct, 31 - direct) <= tolerance;
}

export function amountFits(rule: RecurringRule, amountPaise: number): boolean {
  const tolerance = Math.max(
    Math.round((rule.amountPaise * (rule.tolerancePercent ?? 0)) / 100),
    0,
  );
  return Math.abs(amountPaise - rule.amountPaise) <= tolerance;
}

/**
 * The nearest matching mandate, or null. Sender, direction and (when given)
 * payment mode must agree, the amount must be inside the tolerance window and
 * the debit day inside the day window; the closest amount wins when two rules
 * could both explain the debit.
 */
/** The fields a stored txn must expose to be previewed against a draft mandate. */
export interface PreviewRow {
  id: string;
  amountPaise: number;
  direction: Direction;
  paymentMode: PaymentMode;
  merchantRaw: string | null;
  occurredAt: Date;
  accountId: string | null;
}

/**
 * Rows a draft mandate would have explained. Read-only and deliberately
 * approximate: a stored txn does not keep the alert's From header, so the
 * sender pattern is tested against the merchant text instead.
 */
export function previewMatches(
  rule: RecurringRule,
  rows: PreviewRow[],
  limit = 10,
): PreviewRow[] {
  const matched: PreviewRow[] = [];
  for (const row of rows) {
    if (rule.accountId && row.accountId !== rule.accountId) continue;
    const explanation = matchRecurringDebit(row, row.merchantRaw, row.occurredAt, [rule]);
    if (!explanation) continue;
    matched.push(row);
    if (matched.length >= limit) break;
  }
  return matched;
}

export function matchRecurringDebit(
  candidate: RecurringCandidate,
  from: string | null,
  at: Date,
  rules: RecurringRule[],
): RecurringRule | null {
  if (!candidate.amountPaise || !candidate.direction) return null;

  const sender = (from ?? "").toLowerCase();
  const day = istDayOfMonth(at);
  let best: RecurringRule | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const rule of rules) {
    if (!rule.isActive) continue;
    if (rule.direction !== candidate.direction) continue;
    if (rule.paymentMode && rule.paymentMode !== candidate.paymentMode) continue;
    if (rule.senderPattern && !sender.includes(rule.senderPattern.toLowerCase())) continue;
    if (!amountFits(rule, candidate.amountPaise)) continue;
    if (rule.dayOfMonth && !withinDays(day, rule.dayOfMonth, rule.dayTolerance ?? 5)) continue;

    const score = Math.abs(candidate.amountPaise - rule.amountPaise) / rule.amountPaise;
    if (score < bestScore) {
      best = rule;
      bestScore = score;
    }
  }

  return best;
}
