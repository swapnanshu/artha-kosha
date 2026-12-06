/**
 * Balance arithmetic, pure and Firestore-free so a sign flip is caught by
 * `bun test` rather than by a wrong number on the dashboard.
 *
 * Sign convention: a balance is what the account holds, in paise. Credits add,
 * debits subtract, so a credit card that is owed ₹12,400 carries −1,240,000.
 * The same signed figure appears in `stats_months.byAccount`.
 *
 * Anchor convention: an anchor is stored at the start of an IST month and its
 * `balancePaise` is the balance at that instant. Every movement in that month
 * therefore happened *after* the anchor and must still be applied — that is why
 * the anchor's own month is included here, not skipped. A missing monthly stats
 * document is zero movement, never an error.
 */

/** '2026-11' shifted by whole months; document ids sort as dates. */
export function shiftMonth(yearMonth: string, delta: number): string {
  const [year, month] = yearMonth.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** Whole months from `from` to `to`; negative when `to` is earlier. */
export function monthDistance(from: string, to: string): number {
  const [fromYear, fromMonth] = from.split("-").map(Number);
  const [toYear, toMonth] = to.split("-").map(Number);
  return ((toYear ?? 1970) - (fromYear ?? 1970)) * 12 + ((toMonth ?? 1) - (fromMonth ?? 1));
}

/**
 * The months strictly after the anchor's month, up to and including `through`.
 * Used to size the window that must be read: when the anchor month is already
 * included by the caller (as `balanceFrom` does), the remaining months are the
 * ones after it.
 */
export function monthsAfter(anchorYearMonth: string, throughYearMonth: string): string[] {
  const months: string[] = [];
  let cursor = shiftMonth(anchorYearMonth, 1);
  // A malformed or absurd range must not loop forever.
  let guard = 0;
  while (cursor <= throughYearMonth && guard < 600) {
    months.push(cursor);
    cursor = shiftMonth(cursor, 1);
    guard += 1;
  }
  return months;
}

/** The month's signed movement for one account, or zero when unknown. */
export interface BalanceMonth {
  byAccount?: Record<string, number>;
}

export interface BalanceInput {
  /** The balance at the start of `anchorYearMonth`. */
  anchorPaise: number;
  anchorYearMonth: string;
  /** Signed movement per month. The anchor month, when present, is applied. */
  byMonth: Record<string, BalanceMonth>;
  accountId: string;
  /**
   * Movement inside the anchor month when `byMonth` deliberately omits it.
   * Pass 0 when the anchor month is present, or the month is counted twice.
   */
  partialPaise?: number;
}

/**
 * `anchor + every movement from the anchor month onward`. Months before the
 * anchor are ignored even if a caller passes them: the anchor already speaks
 * for that history.
 */
export function balanceFrom({
  anchorPaise,
  anchorYearMonth,
  byMonth,
  accountId,
  partialPaise = 0,
}: BalanceInput): number {
  let total = anchorPaise + partialPaise;
  for (const [month, stats] of Object.entries(byMonth)) {
    if (month < anchorYearMonth) continue;
    total += stats.byAccount?.[accountId] ?? 0;
  }
  return total;
}
