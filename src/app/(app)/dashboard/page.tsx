import type { Metadata } from "next";
import Link from "next/link";
import { collections } from "@/lib/firestore/collections";
import { getMonthStats, recentMonths } from "@/lib/firestore/stats";
import { listAccountsWithSpend, type AccountWithSpend } from "@/lib/queries/accounts";
import { loadNetWorth } from "@/lib/queries/balances";
import { recalcMonthAction } from "@/app/actions/txn";
import { Button } from "@/components/ui/button";
import { UtilisationBar } from "@/components/utilisation-bar";
import { dueText } from "@/lib/card-metrics";
import {
  formatDateInIst,
  formatDateTimeInIst,
  formatYearMonth,
  yearMonthInIst,
} from "@/lib/dates";
import { formatPaise, formatPaiseCompact } from "@/lib/money";
import { paymentModeLabel } from "@/lib/labels";
import type { Source } from "@/lib/types";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Dashboard" };
export const dynamic = "force-dynamic";

const SOURCE_SLOTS = [
  { id: "gmail-primary", label: "Gmail inbox 1" },
  { id: "gmail-secondary", label: "Gmail inbox 2" },
  { id: "sms-phone", label: "Phone SMS" },
];

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

/** '2026-11' shifted by whole months; document ids sort as dates. */
function shiftMonth(yearMonth: string, delta: number): string {
  const [year, month] = yearMonth.split("-").map(Number);
  const shifted = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

function change(now: number, before: number): string {
  if (before === 0) return now === 0 ? "no change" : "new";
  const percent = Math.round(((now - before) / before) * 100);
  return `${percent > 0 ? "+" : ""}${percent}% vs last month`;
}

/** A true total of what the parser could not turn into a row. Null if it fails. */
async function countPending(): Promise<number | null> {
  try {
    const snapshot = await collections
      .rawAlerts()
      .where("parseStatus", "in", ["parsed_incomplete", "unparsed"])
      .count()
      .get();
    return snapshot.data().count;
  } catch (error) {
    console.error("[dashboard] pending count failed", error);
    return null;
  }
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const currentMonth = yearMonthInIst(new Date());
  const requested = first(params.month);
  // A month in the future has nothing to show and no next page; clamp to now.
  const month =
    MONTH_PATTERN.test(requested) && requested <= currentMonth ? requested : currentMonth;
  const isCurrentMonth = month === currentMonth;
  const previous = shiftMonth(month, -1);
  const next = shiftMonth(month, 1);

  const [stats, prev, trendDocs, recentSnap, categoriesSnap, accounts, sourcesSnap, pending, netWorth] =
    await Promise.all([
      getMonthStats(month),
      getMonthStats(previous),
      // The strip renders six months; asking for twelve read six documents
      // that were never shown.
      recentMonths(6, month),
      collections.txn().where("yearMonth", "==", month).orderBy("occurredAt", "desc").limit(6).get(),
      collections.categories().orderBy("sortOrder", "asc").get(),
      isCurrentMonth ? listAccountsWithSpend() : Promise.resolve([] as AccountWithSpend[]),
      collections.sources().get(),
      countPending(),
      // Net worth is "now", not the month on screen, so it is loaded the same
      // way on every month view and never derived from the month's stats.
      loadNetWorth(),
    ]);

  const categoryName = new Map(categoriesSnap.docs.map((doc) => [doc.id, doc.data().name]));
  const recent = recentSnap.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
  const sources = new Map<string, Source>(
    sourcesSnap.docs.map((doc) => [doc.id, doc.data() as Source]),
  );

  const outflow = stats.outflowLivingPaise + stats.outflowInvestmentPaise;
  const surplus = stats.inflowPaise - outflow;

  // A gap month has no stats document at all, so the window comes from the
  // calendar and a missing entry is a real zero.
  const trendStart = shiftMonth(month, -5);
  const statsByMonth = new Map(trendDocs.map((entry) => [entry.yearMonth, entry.stats]));
  const trend = Array.from({ length: 6 }, (_, index) => shiftMonth(trendStart, index)).map(
    (yearMonth) => {
      const monthStats = statsByMonth.get(yearMonth);
      const inflow = monthStats?.inflowPaise ?? 0;
      const trendOutflow =
        (monthStats?.outflowLivingPaise ?? 0) + (monthStats?.outflowInvestmentPaise ?? 0);
      return {
        yearMonth,
        inflow,
        outflow: trendOutflow,
        net: inflow - trendOutflow,
        count: monthStats?.txnCount ?? 0,
      };
    },
  );
  const peakOutflow = Math.max(...trend.map((row) => row.outflow));

  const cards = [
    { label: "Inflow", paise: stats.inflowPaise, note: change(stats.inflowPaise, prev.inflowPaise) },
    {
      label: "Living outflow",
      paise: stats.outflowLivingPaise,
      note: change(stats.outflowLivingPaise, prev.outflowLivingPaise),
    },
    {
      label: "Investments",
      paise: stats.outflowInvestmentPaise,
      note: change(stats.outflowInvestmentPaise, prev.outflowInvestmentPaise),
    },
    {
      label: "Net surplus",
      paise: surplus,
      note: surplus >= 0 ? "money kept" : "spent from savings",
    },
  ];

  const categoryRows = Object.entries(stats.byCategory)
    .filter(([, paise]) => paise > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const maxCategory = categoryRows[0]?.[1] ?? 0;

  const modeRows = Object.entries(stats.byMode)
    .filter(([, paise]) => paise > 0)
    .sort((a, b) => b[1] - a[1]);

  const cardAccounts = accounts.filter((account) => account.kind === "credit_card" && account.isActive);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{formatYearMonth(month)}</h1>
          <p className="text-sm text-muted-foreground">
            {stats.txnCount} transactions · computed in Asia/Kolkata
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link href={`/dashboard?month=${previous}`} aria-label={`Previous month, ${formatYearMonth(previous)}`}>
              ←
            </Link>
          </Button>
          {month < currentMonth ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/dashboard?month=${next}`} aria-label={`Next month, ${formatYearMonth(next)}`}>
                →
              </Link>
            </Button>
          ) : null}
          {!isCurrentMonth ? (
            <Link href="/dashboard" className="px-1 text-xs text-muted-foreground underline">
              This month
            </Link>
          ) : null}
          <Button asChild size="sm">
            <Link href="/ledger">Quick add</Link>
          </Button>
          <form action={recalcMonthAction}>
            <input type="hidden" name="month" value={month} />
            <Button type="submit" variant="outline" size="sm">
              Recalculate
            </Button>
          </form>
        </div>
      </div>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Net worth</p>
            <p
              className={cn(
                "mt-1 text-3xl font-semibold tabular-nums",
                netWorth.totalPaise < 0 ? "text-danger" : "",
              )}
            >
              {netWorth.anchoredCount === 0 ? "—" : formatPaise(netWorth.totalPaise)}
              {netWorth.anchoredCount > 0 && netWorth.unanchoredCount > 0 ? " (partial)" : ""}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {netWorth.anchoredCount === 0
                ? "Add a balance on Accounts to start."
                : [
                    `As of ${netWorth.oldestAnchorAt ? formatDateInIst(netWorth.oldestAnchorAt) : "—"}`,
                    netWorth.unanchoredCount === 0
                      ? "all accounts anchored"
                      : `${netWorth.unanchoredCount} ${netWorth.unanchoredCount === 1 ? "account has" : "accounts have"} no anchor`,
                    netWorth.staleCount > 0
                      ? `${netWorth.staleCount} ${netWorth.staleCount === 1 ? "anchor is" : "anchors are"} over 45 days old`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </p>
          </div>
          {netWorth.anchoredCount > 0 ? (
            <dl className="flex gap-8 text-sm">
              <div>
                <dt className="text-xs text-muted-foreground">Assets</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {formatPaise(netWorth.assetsPaise)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-muted-foreground">Liabilities</dt>
                <dd className="mt-0.5 font-medium tabular-nums">
                  {formatPaise(netWorth.liabilitiesPaise)}
                  {netWorth.liabilitiesPaise > 0 ? " owed" : ""}
                </dd>
              </div>
            </dl>
          ) : null}
        </div>
        {netWorth.unanchoredCount > 0 ? (
          <Link href="/accounts" className="mt-2 inline-block text-xs underline">
            Anchor the missing accounts →
          </Link>
        ) : null}
      </section>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((card) => (
          <div key={card.label} className="rounded-[var(--radius)] border bg-card p-4">
            <p className="text-xs uppercase tracking-wide text-muted-foreground">{card.label}</p>
            <p className={cn("mt-2 text-2xl font-semibold", card.paise < 0 ? "text-danger" : "")}>
              {formatPaise(card.paise)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{card.note}</p>
          </div>
        ))}
      </div>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-medium">Last six months</h2>
          <span className="text-xs text-muted-foreground">
            net kept each month · bar is total outflow
          </span>
        </div>
        <ol className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-6">
          {trend.map((row) => (
            <li key={row.yearMonth}>
              <Link
                href={`/dashboard?month=${row.yearMonth}`}
                aria-current={row.yearMonth === month ? "page" : undefined}
                title={`${formatPaise(row.inflow)} in · ${formatPaise(row.outflow)} out · ${row.count} transactions`}
                className={cn(
                  "block rounded-md border p-2 hover:opacity-80",
                  row.yearMonth === month ? "border-primary bg-accent" : "bg-muted",
                )}
              >
                <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
                  {formatYearMonth(row.yearMonth)}
                </p>
                <p className={cn("mt-1 text-sm font-semibold", row.net < 0 ? "text-danger" : "")}>
                  {formatPaiseCompact(row.net)}
                </p>
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-background">
                  <div
                    className="h-full rounded-full bg-primary"
                    style={{
                      width: `${peakOutflow > 0 ? Math.round((row.outflow / peakOutflow) * 100) : 0}%`,
                    }}
                  />
                </div>
                <p className="mt-1 text-[10px] text-muted-foreground">
                  in {formatPaiseCompact(row.inflow)} · out {formatPaiseCompact(row.outflow)}
                </p>
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <div className="grid gap-3 lg:grid-cols-3">
        <section className="rounded-[var(--radius)] border bg-card p-4 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Spend by category</h2>
            <Link
              href={`/ledger?month=${month}`}
              className="text-xs text-muted-foreground underline"
            >
              Ledger
            </Link>
          </div>
          {categoryRows.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">
              No spend recorded in {formatYearMonth(month)}.
            </p>
          ) : (
            <ul className="mt-4 space-y-2.5">
              {categoryRows.map(([id, paise]) => (
                <li key={id}>
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span>{categoryName.get(id) ?? "Uncategorised"}</span>
                    <span className="font-medium">{formatPaise(paise)}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary"
                      style={{ width: `${maxCategory > 0 ? Math.round((paise / maxCategory) * 100) : 0}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-[var(--radius)] border bg-card p-4">
          <h2 className="text-sm font-medium">By mode</h2>
          {modeRows.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {modeRows.map(([mode, paise]) => (
                <li key={mode} className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">{paymentModeLabel(mode)}</span>
                  <span className="font-medium">{formatPaise(paise)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <section className="rounded-[var(--radius)] border bg-card p-4 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium">Latest transactions</h2>
            <Link
              href={`/ledger?month=${month}`}
              className="text-xs text-muted-foreground underline"
            >
              All
            </Link>
          </div>
          {recent.length === 0 ? (
            <p className="mt-6 text-sm text-muted-foreground">
              {isCurrentMonth
                ? "Nothing yet — add your first entry from the ledger."
                : `Nothing recorded in ${formatYearMonth(month)}.`}
            </p>
          ) : (
            <ul className="mt-3 divide-y">
              {recent.map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <div className="min-w-0">
                    <Link href={`/ledger/${row.id}`} className="block truncate font-medium hover:underline">
                      {row.merchantRaw ?? categoryName.get(row.categoryId ?? "") ?? "Uncategorised"}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {formatDateInIst(row.occurredAt.toDate())} · {paymentModeLabel(row.paymentMode)}
                    </span>
                  </div>
                  <span
                    className={cn(
                      "whitespace-nowrap font-medium",
                      row.direction === "credit" ? "text-primary" : "",
                    )}
                  >
                    {row.direction === "credit" ? "+" : "−"}
                    {formatPaise(row.amountPaise)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="space-y-3">
          <div className="rounded-[var(--radius)] border bg-card p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-medium">Needs review</h2>
              <Link href="/sources" className="text-xs text-muted-foreground underline">
                All messages
              </Link>
            </div>
            {pending === null ? (
              <p className="mt-3 text-sm text-muted-foreground">Count unavailable right now.</p>
            ) : pending === 0 ? (
              <p className="mt-3 text-sm text-muted-foreground">Nothing waiting.</p>
            ) : (
              <>
                <p className="mt-2 text-2xl font-semibold">{pending}</p>
                <p className="text-xs text-muted-foreground">
                  {pending === 1 ? "message" : "messages"} the parser could not turn into a row
                </p>
                <Link href="/sources" className="mt-2 inline-block text-xs underline">
                  Review them →
                </Link>
              </>
            )}
          </div>

          <div className="rounded-[var(--radius)] border bg-card p-4">
            <h2 className="text-sm font-medium">Sources</h2>
            <ul className="mt-3 space-y-2.5 text-sm">
              {SOURCE_SLOTS.map((slot) => {
                const source = sources.get(slot.id);
                // Gmail is connected only while a sealed refresh token exists; the
                // SMS source appears the first time the phone forwards something.
                const connected = slot.id === "sms-phone" ? Boolean(source) : Boolean(source?.gmail);
                return (
                  <li key={slot.id}>
                    <div className="flex items-center justify-between gap-2">
                      <span>{slot.label}</span>
                      <span
                        className={cn(
                          "rounded-full px-2 py-0.5 text-xs",
                          connected
                            ? "bg-accent text-primary"
                            : "bg-muted text-muted-foreground",
                        )}
                      >
                        {connected ? "connected" : "not connected"}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {source?.lastSyncedAt
                        ? `last synced ${formatDateTimeInIst(source.lastSyncedAt.toDate())}`
                        : connected
                          ? "not synced yet"
                          : "connect from Sources"}
                    </p>
                    {source?.lastError ? (
                      <p className="mt-1 text-xs text-danger">{source.lastError}</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>

          {isCurrentMonth ? (
            <div className="rounded-[var(--radius)] border bg-card p-4">
              <h2 className="text-sm font-medium">Cards</h2>
              {cardAccounts.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  No credit cards yet. <Link href="/accounts" className="underline">Add one</Link>.
                </p>
              ) : (
                <ul className="mt-3 space-y-3 text-sm">
                  {cardAccounts.map((account) => {
                    const due = dueText(account.daysToDue, account.overdueDays);
                    return (
                      <li key={account.id} className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span>{account.name}</span>
                          <span className="font-medium">{formatPaise(account.cycleSpendPaise)}</span>
                        </div>
                        {account.creditLimitPaise && account.utilisationBasisPoints !== null ? (
                          <>
                            <p className="text-xs text-muted-foreground">
                              of {formatPaise(account.creditLimitPaise)} •{" "}
                              {Math.round(account.utilisationBasisPoints / 100)}%
                            </p>
                            <UtilisationBar
                              basisPoints={account.utilisationBasisPoints}
                              label={`${account.name} utilisation`}
                            />
                          </>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            No limit set — add one on Accounts.
                          </p>
                        )}
                        <p
                          className={cn(
                            "text-xs",
                            account.overdueDays ? "text-danger" : "text-muted-foreground",
                          )}
                        >
                          {account.cycle}
                          {due ? ` · ${due}` : ""}
                          {account.dueDate && account.billPaise > 0 && !account.isSettled
                            ? ` · due by ${formatDateInIst(account.dueDate)}`
                            : ""}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
