import "server-only";
import { collections } from "@/lib/firestore/collections";
import { recentMonths } from "@/lib/firestore/stats";
import { yearMonthInIst } from "@/lib/dates";
import { balanceFrom, monthDistance } from "@/lib/balance-math";
import type { Account, BalanceAnchor } from "@/lib/types";

/** An anchor older than this is worth re-stating, even if nothing looks wrong. */
const STALE_DAYS = 45;
/** Older anchors would need more point reads than a page should spend. */
const MAX_WINDOW = 24;

export interface AccountBalance {
  accountId: string;
  /** null when the account has never been anchored: never render this as ₹0. */
  balancePaise: number | null;
  anchorAt: Date | null;
  anchorSource: "statement" | "manual" | null;
  monthsCovered: number;
  isStale: boolean;
  needsAnchor: boolean;
}

/**
 * Re-stating a balance in the same month writes a second anchor at the same
 * instant, so `at` alone cannot say which is current. The later one is the one
 * the owner just recorded; a tie there would silently resurrect the older
 * number.
 */
function isNewer(candidate: BalanceAnchor, current: BalanceAnchor | undefined): boolean {
  if (!current) return true;
  const byAt = candidate.at.toMillis() - current.at.toMillis();
  if (byAt !== 0) return byAt > 0;
  return (candidate.createdAt?.toMillis() ?? 0) >= (current.createdAt?.toMillis() ?? 0);
}

/**
 * Indexes this path relies on, all of them automatic:
 *   - `accounts` is a collection read (no orderBy),
 *   - `balanceAnchors` uses the single-field `at` index (desc),
 *   - `recentMonths` is 1–24 point reads by document id.
 * There is deliberately no (accountId, at) composite: anchors per account are
 * few, and the page takes the newest in memory.
 */
export async function loadBalances(): Promise<Map<string, AccountBalance>> {
  const accountsSnap = await collections.accounts().get();
  const accounts = accountsSnap.docs.map((doc) => ({ id: doc.id, ...(doc.data() as Account) }));

  const anchorsSnap = await collections
    .balanceAnchors()
    .orderBy("at", "desc")
    .limit(Math.max(12, accounts.length * 3))
    .get();

  const newest = new Map<string, BalanceAnchor>();
  for (const doc of anchorsSnap.docs) {
    const anchor = doc.data();
    if (isNewer(anchor, newest.get(anchor.accountId))) newest.set(anchor.accountId, anchor);
  }

  const now = new Date();
  const currentMonth = yearMonthInIst(now);

  // The anchor month is included (an anchor sits at its start), so a window of
  // `distance + 1` covers every month from the oldest anchor through today.
  let window = 1;
  for (const anchor of newest.values()) {
    const distance = monthDistance(yearMonthInIst(anchor.at.toDate()), currentMonth) + 1;
    if (distance > window) window = distance;
  }
  window = Math.min(Math.max(window, 1), MAX_WINDOW);

  const months = await recentMonths(window, currentMonth);
  const byMonth = Object.fromEntries(
    months.map(({ yearMonth, stats }) => [yearMonth, { byAccount: stats.byAccount }]),
  );

  const balances = new Map<string, AccountBalance>();
  for (const account of accounts) {
    const anchor = newest.get(account.id);
    if (!anchor) {
      balances.set(account.id, {
        accountId: account.id,
        balancePaise: null,
        anchorAt: null,
        anchorSource: null,
        monthsCovered: 0,
        isStale: false,
        needsAnchor: true,
      });
      continue;
    }

    const anchorMonth = yearMonthInIst(anchor.at.toDate());
    const ageDays = (now.getTime() - anchor.at.toMillis()) / 86_400_000;

    balances.set(account.id, {
      accountId: account.id,
      balancePaise: balanceFrom({
        anchorPaise: anchor.balancePaise,
        anchorYearMonth: anchorMonth,
        byMonth,
        accountId: account.id,
      }),
      anchorAt: anchor.at.toDate(),
      anchorSource: anchor.source,
      monthsCovered: Math.min(
        MAX_WINDOW,
        Math.max(0, monthDistance(anchorMonth, currentMonth)) + 1,
      ),
      isStale: account.isActive && ageDays > STALE_DAYS,
      needsAnchor: false,
    });
  }

  return balances;
}
