/**
 * The month counters as pure arithmetic: no Firestore, no `server-only`, no
 * environment. `stats.ts` wraps these numbers in `FieldValue.increment` inside
 * the same atomic write as the transaction they describe.
 */

/** A real key, never a null case: the ledger groups "no category" under it. */
export const UNCATEGORISED = "uncategorised";

/** A real key too: a row that arrived before its account existed still moved. */
export const UNASSIGNED_ACCOUNT = "unassigned";

export type StatsCategoryKind = "expense" | "income" | "transfer" | "investment" | "uncategorised";

export type CategoryKindLookup = (categoryId: string | null) => StatsCategoryKind;

/** The only fields of a txn the counters need, so tests can build one by hand. */
export interface StatsTxn {
  amountPaise: number;
  direction: "debit" | "credit";
  categoryId: string | null;
  accountId?: string | null;
  paymentMode: string;
  splits?: ReadonlyArray<{ amountPaise: number; categoryId: string | null }> | null;
}

export interface StatsDelta {
  inflowPaise: number;
  outflowLivingPaise: number;
  outflowInvestmentPaise: number;
  txnCount: number;
  byCategory: Record<string, number>;
  byMode: Record<string, number>;
  /**
   * Signed paise per account (credits − debits), keyed by account id or
   * `unassigned`. Kept out of `byCategory` because it answers a different
   * question: what moved through which account, not what the money was for.
   */
  byAccount: Record<string, number>;
}

export function emptyDelta(): StatsDelta {
  return {
    inflowPaise: 0,
    outflowLivingPaise: 0,
    outflowInvestmentPaise: 0,
    txnCount: 0,
    byCategory: {},
    byMode: {},
    byAccount: {},
  };
}

function bump(map: Record<string, number>, key: string, amount: number): void {
  map[key] = (map[key] ?? 0) + amount;
}

/**
 * What one live txn adds to its month. Transfers (own-account moves and
 * credit-card bill payments) are counted in the ledger but never as inflow or
 * outflow, because that money never left the owner.
 *
 * `byAccount` is computed first and deliberately includes transfers: a card
 * bill paid from a bank account is money leaving that bank and clearing that
 * card, and a balance that ignored it would be wrong on both sides.
 *
 * Split lines only stand in for the row when they add up to its amount: a
 * mismatch (a script, a manual fix, a bad import) would otherwise make
 * `byCategory` disagree with the month's categorized total, so the row falls
 * back to its primary category instead.
 */
export function contributionOf(txn: StatsTxn, kindOf: CategoryKindLookup): StatsDelta {
  const delta = emptyDelta();

  // Signed movement, before the transfer early return. Credits add, debits
  // subtract; a card balance therefore reads negative when money is owed.
  const signed = txn.direction === "credit" ? txn.amountPaise : -txn.amountPaise;
  bump(delta.byAccount, txn.accountId || UNASSIGNED_ACCOUNT, signed);

  const kind = kindOf(txn.categoryId);
  if (kind === "transfer") return delta;

  delta.txnCount = 1;
  if (txn.direction === "credit") {
    delta.inflowPaise += txn.amountPaise;
  } else if (kind === "investment") {
    delta.outflowInvestmentPaise += txn.amountPaise;
  } else {
    delta.outflowLivingPaise += txn.amountPaise;
  }

  const splits = Array.isArray(txn.splits) ? txn.splits : [];
  const splitSum = splits.reduce((total, line) => total + line.amountPaise, 0);
  const usable = splits.length > 0 && splitSum === txn.amountPaise ? splits : [];
  const lines =
    usable.length > 0
      ? usable
      : [
          {
            amountPaise: txn.amountPaise,
            categoryId: txn.categoryId ?? UNCATEGORISED,
          },
        ];
  for (const line of lines) {
    bump(delta.byCategory, line.categoryId || UNCATEGORISED, line.amountPaise);
  }
  bump(delta.byMode, txn.paymentMode, txn.amountPaise);
  return delta;
}

export function addDelta(target: StatsDelta, delta: StatsDelta, sign: 1 | -1): void {
  target.inflowPaise += sign * delta.inflowPaise;
  target.outflowLivingPaise += sign * delta.outflowLivingPaise;
  target.outflowInvestmentPaise += sign * delta.outflowInvestmentPaise;
  target.txnCount += sign * delta.txnCount;
  for (const [key, value] of Object.entries(delta.byCategory)) {
    bump(target.byCategory, key, sign * value);
  }
  for (const [key, value] of Object.entries(delta.byMode)) {
    bump(target.byMode, key, sign * value);
  }
  for (const [key, value] of Object.entries(delta.byAccount)) {
    bump(target.byAccount, key, sign * value);
  }
}

export function isEmptyDelta(delta: StatsDelta): boolean {
  return (
    delta.inflowPaise === 0 &&
    delta.outflowLivingPaise === 0 &&
    delta.outflowInvestmentPaise === 0 &&
    delta.txnCount === 0 &&
    Object.keys(delta.byCategory).length === 0 &&
    Object.keys(delta.byMode).length === 0 &&
    Object.keys(delta.byAccount).length === 0
  );
}

/** Plain signed numbers; zero fields are dropped so a merge never writes them. */
export interface StatsFieldDelta {
  inflowPaise?: number;
  outflowLivingPaise?: number;
  outflowInvestmentPaise?: number;
  txnCount?: number;
  byCategory?: Record<string, number>;
  byMode?: Record<string, number>;
  byAccount?: Record<string, number>;
}

/**
 * The fields one month document changes by. `stats.ts` turns each number into
 * `FieldValue.increment`, which stays there because it needs the Admin SDK.
 */
export function deltaFields(delta: StatsDelta, sign: 1 | -1): StatsFieldDelta {
  const fields: StatsFieldDelta = {};
  if (delta.inflowPaise !== 0) fields.inflowPaise = sign * delta.inflowPaise;
  if (delta.outflowLivingPaise !== 0) {
    fields.outflowLivingPaise = sign * delta.outflowLivingPaise;
  }
  if (delta.outflowInvestmentPaise !== 0) {
    fields.outflowInvestmentPaise = sign * delta.outflowInvestmentPaise;
  }
  if (delta.txnCount !== 0) fields.txnCount = sign * delta.txnCount;

  const byCategory: Record<string, number> = {};
  for (const [key, value] of Object.entries(delta.byCategory)) {
    if (value !== 0) byCategory[key] = sign * value;
  }
  if (Object.keys(byCategory).length > 0) fields.byCategory = byCategory;

  const byMode: Record<string, number> = {};
  for (const [key, value] of Object.entries(delta.byMode)) {
    if (value !== 0) byMode[key] = sign * value;
  }
  if (Object.keys(byMode).length > 0) fields.byMode = byMode;

  const byAccount: Record<string, number> = {};
  for (const [key, value] of Object.entries(delta.byAccount)) {
    if (value !== 0) byAccount[key] = sign * value;
  }
  if (Object.keys(byAccount).length > 0) fields.byAccount = byAccount;

  return fields;
}
