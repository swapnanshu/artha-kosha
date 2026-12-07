import type { Metadata } from "next";
import Link from "next/link";
import { collections } from "@/lib/firestore/collections";
import { getMonthStats } from "@/lib/firestore/stats";
import { listTxns } from "@/lib/queries/ledger";
import { getTxn } from "@/lib/firestore/txnWrite";
import { formatDateInIst, formatYearMonth, toDatetimeLocalIst, yearMonthInIst } from "@/lib/dates";
import { formatPaise, paiseToInput } from "@/lib/money";
import { paymentModeLabel } from "@/lib/labels";
import { TxnForm, type TxnDefaults } from "@/components/txn-form";
import { parseAlert } from "@/lib/ingest/parse";
import { dismissAlertAction } from "@/app/actions/sources";
import type { RawAlert } from "@/lib/types";
import { FilterBar } from "@/components/filter-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Ledger" };
export const dynamic = "force-dynamic";

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

function channelLabel(sourceId: string): string {
  if (sourceId === "gmail-primary") return "Gmail inbox 1";
  if (sourceId === "gmail-secondary") return "Gmail inbox 2";
  if (sourceId === "sms-phone") return "Phone SMS";
  return sourceId;
}

/**
 * A message the owner chose to add by hand. A row already linked, dismissed or
 * entered manually is not review material any more.
 */
async function loadReviewAlert(id: string): Promise<{ id: string; alert: RawAlert } | null> {
  if (!/^[A-Za-z0-9_-]{3,200}$/.test(id)) return null;
  const snapshot = await collections.rawAlerts().doc(id).get();
  if (!snapshot.exists) return null;
  const alert = snapshot.data() as RawAlert;
  if (alert.txnId || alert.parseStatus === "ignored" || alert.parseStatus === "manual") return null;
  return { id: snapshot.id, alert };
}

/** The last 12 IST months, plus whatever month is being viewed. */
function monthOptions(current: string): string[] {
  const options: string[] = [];
  const [year, month] = current.split("-").map(Number);
  const cursor = new Date(Date.UTC(year ?? 2026, (month ?? 1) - 1, 1));
  for (let index = 0; index < 12; index += 1) {
    const shifted = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() - index, 1));
    options.push(
      `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`,
    );
  }
  return options;
}

export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const monthParam = first(params.month);
  const month = /^\d{4}-\d{2}$/.test(monthParam) ? monthParam : yearMonthInIst(new Date());

  const values = {
    month,
    categoryId: first(params.categoryId),
    accountId: first(params.accountId),
    paymentMode: first(params.paymentMode),
    q: first(params.q),
  };
  const cursor = first(params.cursor) || null;
  const alertParam = first(params.alert);
  const updatedParam = first(params.updated);

  const [categoriesSnap, accountsSnap, page, stats] = await Promise.all([
    collections.categories().orderBy("sortOrder", "asc").get(),
    collections.accounts().orderBy("name", "asc").get(),
    listTxns(
      {
        month: values.month,
        categoryId: values.categoryId || null,
        accountId: values.accountId || null,
        paymentMode: values.paymentMode || null,
        q: values.q || null,
      },
      cursor,
    ),
    getMonthStats(month),
  ]);

  const allCategories = categoriesSnap.docs.map((doc) => ({
    id: doc.id,
    name: doc.data().name,
    kind: doc.data().kind,
    isArchived: doc.data().isArchived === true,
  }));
  // Archived categories leave the pickers but still name the rows that used
  // them, so the display map is built from every category.
  const categories = allCategories.filter((category) => !category.isArchived);
  const accounts = accountsSnap.docs
    .map((doc) => ({
      id: doc.id,
      name: doc.data().name,
      isActive: doc.data().isActive,
      last4: doc.data().last4 as string | null,
    }))
    .filter((account) => account.isActive);

  const reviewAlert = alertParam ? await loadReviewAlert(alertParam) : null;
  // Everything the message itself can prove is filled in: amount, direction,
  // date, payment mode and (through the last 4) the account. Only the category
  // and a payee name still need a human.
  const reviewDefaults: TxnDefaults | null = (() => {
    if (!reviewAlert) return null;
    const receivedAt = reviewAlert.alert.receivedAt.toDate();
    const parsed = parseAlert({
      from: reviewAlert.alert.from,
      subject: reviewAlert.alert.subject ?? null,
      body: reviewAlert.alert.body,
      receivedAt,
    });
    const amountPaise = parsed.amountPaise ?? reviewAlert.alert.candidate?.amountPaise ?? null;
    const last4 = parsed.last4 ?? reviewAlert.alert.candidate?.last4 ?? null;
    return {
      id: "",
      amount: amountPaise === null ? "" : paiseToInput(amountPaise),
      direction: parsed.direction ?? reviewAlert.alert.candidate?.direction ?? "debit",
      categoryId: null,
      accountId: accounts.find((account) => last4 && account.last4 === last4)?.id ?? null,
      occurredAtLocal: toDatetimeLocalIst(parsed.occurredAt ?? receivedAt),
      paymentMode: parsed.paymentMode,
      merchantRaw: parsed.merchantRaw ?? reviewAlert.alert.candidate?.merchantRaw ?? null,
      last4,
      notes: null,
    };
  })();

  const categoryName = new Map(allCategories.map((category) => [category.id, category.name]));
  const accountLabel = new Map(
    accounts.map((account) => [
      account.id,
      account.last4 ? `${account.name} ••${account.last4}` : account.name,
    ]),
  );

  // Landing back from an edit: the saved row is named here and highlighted in
  // the table below, so the confirmation is the ledger entry itself rather than
  // a link that loops back into the form it came from.
  const updatedTxn = /^[A-Za-z0-9_-]{3,200}$/.test(updatedParam)
    ? await getTxn(updatedParam)
    : null;

  const exportQuery = new URLSearchParams({ month: values.month });
  if (values.categoryId) exportQuery.set("categoryId", values.categoryId);
  if (values.accountId) exportQuery.set("accountId", values.accountId);
  if (values.paymentMode) exportQuery.set("paymentMode", values.paymentMode);
  if (values.q) exportQuery.set("q", values.q);

  const nextQuery = new URLSearchParams({
    ...values,
    ...(page.nextCursor ? { cursor: page.nextCursor } : {}),
  });

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Ledger</h1>
          <p className="text-sm text-muted-foreground">
            {formatYearMonth(month)} · {stats.txnCount} transactions · in{" "}
            {formatPaise(stats.inflowPaise)} · out{" "}
            {formatPaise(stats.outflowLivingPaise + stats.outflowInvestmentPaise)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={`/api/export?${exportQuery.toString()}`}
            className="inline-flex h-9 items-center rounded-md border bg-card px-4 text-sm hover:bg-muted"
          >
            Export CSV
          </a>
        </div>
      </div>

      {updatedTxn ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-primary/40 bg-accent px-3 py-2 text-sm">
          <span className="font-medium">Changes saved</span>
          <span>
            {updatedTxn.merchantRaw ?? "Transaction"} · {formatPaise(updatedTxn.amountPaise)} ·{" "}
            {categoryName.get(updatedTxn.categoryId ?? "") ?? "Uncategorised"}
          </span>
          <Link
            href={`/ledger?month=${month}`}
            className="ml-auto text-xs text-muted-foreground underline"
          >
            Dismiss
          </Link>
        </div>
      ) : null}

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <h2 className="mb-3 text-sm font-medium">
          {reviewAlert ? "Review this message" : "Quick add"}
        </h2>
        {reviewAlert ? (
          <div className="mb-4 space-y-2 rounded-md border border-primary/30 bg-accent/60 p-3">
            <p className="text-xs text-muted-foreground">
              {channelLabel(reviewAlert.alert.sourceId)} ·{" "}
              {formatDateInIst(reviewAlert.alert.receivedAt.toDate())}
              {reviewAlert.alert.from ? ` · ${reviewAlert.alert.from}` : ""}
            </p>
            {reviewAlert.alert.subject ? (
              <p className="text-sm font-medium break-words">{reviewAlert.alert.subject}</p>
            ) : null}
            <p className="max-h-40 overflow-y-auto whitespace-pre-line break-words text-xs text-muted-foreground">
              {reviewAlert.alert.body}
            </p>
            <p className="text-xs">
              Amount, date, mode and account are prefilled where the message allowed it. Pick the
              category, fix anything that looks off, then save — the message is cleared from the
              queue.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <form action={dismissAlertAction}>
                <input type="hidden" name="id" value={reviewAlert.id} />
                <Button type="submit" variant="ghost" size="sm">
                  Dismiss
                </Button>
              </form>
              <Link href="/sources" className="text-xs underline">
                Back to review queue
              </Link>
            </div>
          </div>
        ) : null}
        <TxnForm
          mode="create"
          categories={categories}
          accounts={accounts}
          nowLocal={toDatetimeLocalIst(new Date())}
          defaults={reviewDefaults ?? undefined}
          alertId={reviewAlert?.id ?? null}
        />
      </section>

      <section className="space-y-3">
        <FilterBar
          values={values}
          months={monthOptions(month)}
          categories={categories}
          accounts={accounts}
        />
        {page.ignored.length > 0 ? (
          <p className="text-xs text-muted-foreground">
            {page.ignored.join(" and ")} ignored: this index set combines month with account and
            category only. Clear one to use it.
          </p>
        ) : null}
      </section>

      <div className="overflow-x-auto rounded-[var(--radius)] border bg-card">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className="px-4 py-3 font-medium">Date</th>
              <th className="px-4 py-3 font-medium">Merchant</th>
              <th className="px-4 py-3 font-medium">Category</th>
              <th className="px-4 py-3 font-medium">Account</th>
              <th className="px-4 py-3 font-medium">Mode</th>
              <th className="px-4 py-3 text-right font-medium">Amount</th>
            </tr>
          </thead>
          <tbody>
            {page.rows.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-12 text-center text-muted-foreground">
                  Nothing in {formatYearMonth(month)} for these filters.
                </td>
              </tr>
            ) : null}
            {page.rows.map((row) => {
              const label = categoryName.get(row.categoryId ?? "") ?? "Uncategorised";
              return (
                <tr
                  key={row.id}
                  className={cn(
                    "border-b last:border-0 hover:bg-muted/50",
                    row.id === updatedTxn?.id && "bg-accent/70",
                  )}
                >
                  <td className="whitespace-nowrap px-4 py-2.5 text-muted-foreground">
                    {formatDateInIst(row.occurredAt.toDate())}
                  </td>
                  <td className="px-4 py-2.5">
                    <Link href={`/ledger/${row.id}`} className="font-medium hover:underline">
                      {row.merchantRaw ?? "—"}
                    </Link>
                    {row.splits && row.splits.length > 0 ? (
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        split {row.splits.length}
                      </span>
                    ) : null}
                    {row.alertCount > 1 ? (
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                        {row.alertCount} sources
                      </span>
                    ) : null}
                  </td>
                  <td className="px-4 py-2.5">{label}</td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {accountLabel.get(row.accountId ?? "") ?? "—"}
                  </td>
                  <td className="px-4 py-2.5 text-muted-foreground">
                    {paymentModeLabel(row.paymentMode)}
                  </td>
                  <td
                    className={cn(
                      "whitespace-nowrap px-4 py-2.5 text-right font-medium",
                      row.direction === "credit" ? "text-primary" : "text-foreground",
                    )}
                  >
                    {row.direction === "credit" ? "+" : "−"}
                    {formatPaise(row.amountPaise)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="flex items-center justify-between gap-3 text-sm">
        <p className="text-muted-foreground">50 rows per page.</p>
        {page.nextCursor ? (
          <Button asChild variant="outline" size="sm">
            <Link href={`/ledger?${nextQuery.toString()}`}>Next 50 →</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}
