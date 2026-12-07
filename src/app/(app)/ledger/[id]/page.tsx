import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { collections } from "@/lib/firestore/collections";
import { getTxn } from "@/lib/firestore/txnWrite";
import { findPairCandidates, findPairCounterpart } from "@/lib/firestore/pairing";
import { deleteTxnAction, unmergeAlertAction } from "@/app/actions/txn";
import { TxnForm } from "@/components/txn-form";
import { RemoveSplit, SplitEditor } from "@/components/split-editor";
import { PairWithTransfer, UnlinkTransfer } from "@/components/pair-transfer";
import { Button } from "@/components/ui/button";
import { formatDateInIst, toDatetimeLocalIst } from "@/lib/dates";
import type { RawAlert, Source } from "@/lib/types";
import { formatPaise, paiseToInput } from "@/lib/money";
import { paymentModeLabel } from "@/lib/labels";

export const metadata: Metadata = { title: "Transaction" };
export const dynamic = "force-dynamic";

export default async function TxnDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const [txn, categoriesSnap, accountsSnap] = await Promise.all([
    getTxn(id),
    collections.categories().orderBy("sortOrder", "asc").get(),
    collections.accounts().orderBy("name", "asc").get(),
  ]);

  if (!txn) notFound();

  const [alertSnaps, sourcesSnap] = await Promise.all([
    Promise.all((txn.alertIds ?? []).map((alertId) => collections.rawAlerts().doc(alertId).get())),
    collections.sources().get(),
  ]);

  const sourceLabel = new Map(sourcesSnap.docs.map((doc) => [doc.id, (doc.data() as Source).label]));
  const alerts = alertSnaps
    .filter((snapshot) => snapshot.exists)
    .map((snapshot) => ({ id: snapshot.id, ...(snapshot.data() as RawAlert) }));

  const categories = categoriesSnap.docs.map((doc) => ({
    id: doc.id,
    name: doc.data().name,
    kind: doc.data().kind,
  }));
  const allAccounts = accountsSnap.docs.map((doc) => ({ id: doc.id, name: doc.data().name }));
  const accounts = accountsSnap.docs
    .map((doc) => ({ id: doc.id, name: doc.data().name, isActive: doc.data().isActive }))
    .filter((account) => account.isActive);

  // Only one of these can apply to a row: a pair names its other leg, an
  // unpaired row may offer candidates, and anything else needs no query.
  const counterpart = txn.transferGroupId
    ? await findPairCounterpart(txn.transferGroupId, txn.id)
    : null;
  const pairCandidates = txn.transferGroupId
    ? []
    : await findPairCandidates(txn, allAccounts);

  // Which channel(s) actually produced this row, instead of a hardcoded word.
  const sourceNames = [
    ...new Set(alerts.map((alert) => sourceLabel.get(alert.sourceId) ?? alert.sourceId)),
  ].join(", ");

  const initialSplits =
    txn.splits?.map((line) => ({
      amount: paiseToInput(line.amountPaise),
      categoryId: line.categoryId,
      notes: line.notes ?? "",
    })) ?? [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            href={txn.yearMonth.startsWith("zz-") ? "/ledger" : `/ledger?month=${txn.yearMonth}`}
            className="text-sm text-muted-foreground underline"
          >
            ← Ledger
          </Link>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">
            {txn.merchantRaw ?? "Transaction"} · {formatPaise(txn.amountPaise)}
          </h1>
          <p className="text-sm text-muted-foreground">
            {formatDateInIst(txn.occurredAt.toDate())} · {paymentModeLabel(txn.paymentMode)} ·{" "}
            {txn.direction === "credit" ? "credit" : "debit"}
            {txn.isInternalTransfer ? " · internal transfer" : ""}
            {txn.isInvestment ? " · investment" : ""}
          </p>
        </div>
        {txn.deletedAt ? (
          <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">deleted</span>
        ) : null}
      </div>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <h2 className="mb-3 text-sm font-medium">Edit</h2>
        <TxnForm
          mode="edit"
          categories={categories}
          accounts={accounts}
          nowLocal={toDatetimeLocalIst(txn.occurredAt.toDate())}
          defaults={{
            id: txn.id,
            amount: paiseToInput(txn.amountPaise),
            direction: txn.direction,
            categoryId: txn.categoryId,
            accountId: txn.accountId,
            occurredAtLocal: toDatetimeLocalIst(txn.occurredAt.toDate()),
            paymentMode: txn.paymentMode,
            merchantRaw: txn.merchantRaw,
            last4: txn.last4,
            notes: txn.notes,
          }}
        />
      </section>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <h2 className="text-sm font-medium">Split across categories</h2>
        <p className="mb-3 mt-1 text-xs text-muted-foreground">
          Lines must add up to exactly {formatPaise(txn.amountPaise)}. The category totals follow the split; the
          transaction still counts once.
        </p>
        <SplitEditor
          id={txn.id}
          amount={paiseToInput(txn.amountPaise)}
          categories={categories}
          initial={initialSplits}
        />
        {initialSplits.length > 0 ? <RemoveSplit id={txn.id} /> : null}
      </section>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <h2 className="mb-3 text-sm font-medium">Transfer</h2>
        {txn.transferGroupId ? (
          <UnlinkTransfer
            id={txn.id}
            counterpart={
              counterpart
                ? {
                    id: counterpart.id,
                    amountPaise: counterpart.amountPaise,
                    merchantRaw: counterpart.merchantRaw,
                  }
                : null
            }
          />
        ) : txn.deletedAt ? (
          <p className="text-sm text-muted-foreground">A deleted row cannot be linked to a transfer.</p>
        ) : !txn.accountId ? (
          <p className="text-sm text-muted-foreground">
            Assign an account to this row before linking it to a transfer.
          </p>
        ) : (
          <PairWithTransfer
            id={txn.id}
            candidates={pairCandidates.map((candidate) => ({
              id: candidate.id,
              merchantRaw: candidate.merchantRaw,
              occurredAt: candidate.occurredAt,
              accountName: candidate.accountName,
            }))}
          />
        )}
      </section>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Alerts</h2>
          {alerts.length > 1 ? (
            <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] text-primary">
              {alerts.length} sources
            </span>
          ) : null}
        </div>
        {alerts.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            Entered by hand; no bank alert is linked to this row.
          </p>
        ) : (
          <ul className="mt-3 divide-y">
            {alerts.map((alert) => (
              <li key={alert.id} className="flex flex-wrap items-start gap-3 py-2 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-muted-foreground">
                    {sourceLabel.get(alert.sourceId) ?? alert.sourceId} ·{" "}
                    {formatDateInIst(alert.receivedAt.toDate())}
                    {alert.from ? ` · ${alert.from}` : ""}
                  </p>
                  <p className="mt-1 line-clamp-2 break-words text-muted-foreground">{alert.body}</p>
                </div>
                {alerts.length > 1 ? (
                  <form action={unmergeAlertAction}>
                    <input type="hidden" name="id" value={txn.id} />
                    <input type="hidden" name="alertId" value={alert.id} />
                    <Button type="submit" variant="ghost" size="sm">
                      Not a duplicate
                    </Button>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <details>
          <summary className="cursor-pointer text-sm font-medium text-danger">Delete this transaction</summary>
          <p className="mt-2 text-xs text-muted-foreground">
            Soft delete: the row is hidden and this month&apos;s totals are corrected. The document and its audit
            entry stay in Firestore.
          </p>
          <form action={deleteTxnAction} className="mt-3">
            <input type="hidden" name="id" value={txn.id} />
            <Button type="submit" variant="outline" size="sm" className="text-danger">
              Delete
            </Button>
          </form>
        </details>
      </section>

      <dl className="grid gap-2 text-xs text-muted-foreground sm:grid-cols-2">
        <div>
          <dt className="uppercase tracking-wide">Source</dt>
          <dd>{sourceNames || "manual entry"} · category source {txn.categorySource}</dd>
        </div>
        <div>
          <dt className="uppercase tracking-wide">Links</dt>
          <dd>
            {txn.alertCount > 0 ? `${txn.alertCount} alert(s)` : "no linked alerts"} · reference{" "}
            {txn.referenceId ?? "none"}
          </dd>
        </div>
      </dl>
    </div>
  );
}
