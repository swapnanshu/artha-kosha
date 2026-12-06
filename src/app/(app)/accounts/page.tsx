import type { Metadata } from "next";
import Link from "next/link";
import { listAccountsWithSpend, listUnassignedCardPayments } from "@/lib/queries/accounts";
import { loadBalances } from "@/lib/queries/balances";
import { BalanceAnchorForm } from "@/components/balance-anchor-form";
import { ReconcileForm } from "@/components/reconcile-form";
import { AccountForm } from "@/components/account-form";
import { UtilisationBar } from "@/components/utilisation-bar";
import { dueText } from "@/lib/card-metrics";
import { toggleAccountAction } from "@/app/actions/account";
import { assignCardPaymentAction, clearCardPaymentAction } from "@/app/actions/card-payment";
import { Button } from "@/components/ui/button";
import { formatPaise, paiseToInput } from "@/lib/money";
import { accountKindLabel } from "@/lib/labels";
import { formatDateInIst, istDate, istDayParts, yearMonthInIst } from "@/lib/dates";

export const metadata: Metadata = { title: "Accounts" };
export const dynamic = "force-dynamic";

const selectClass =
  "h-8 rounded-md border bg-background px-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const editingId = typeof params.edit === "string" ? params.edit : null;

  const accounts = await listAccountsWithSpend();
  const balances = await loadBalances();
  const now = new Date();
  const currentMonth = yearMonthInIst(now);
  const todayParts = istDayParts(now);
  // An anchor is stated for a month, and stored at its start.
  const anchorDefaultDate = `${todayParts.year}-${String(todayParts.month).padStart(2, "0")}-01`;
  const anchorInstant = istDate(todayParts.year, todayParts.month, 1);
  const editing = editingId ? accounts.find((account) => account.id === editingId) : undefined;
  const cards = accounts.filter((account) => account.kind === "credit_card" && account.isActive);
  const queue = await listUnassignedCardPayments(accounts);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Accounts</h1>
        <p className="text-sm text-muted-foreground">
          Cycle spend for {yearMonthInIst(new Date())}, IST. Credit cards use their own statement window; nothing else
          uses the calendar month.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {accounts.map((account) => {
          const due = dueText(account.daysToDue, account.overdueDays);
          return (
            <div key={account.id} className="rounded-[var(--radius)] border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-medium">{account.name}</h2>
                  <p className="text-xs text-muted-foreground">
                    {accountKindLabel(account.kind)}
                    {account.institution ? ` · ${account.institution}` : ""}
                    {account.last4 ? ` · ••${account.last4}` : ""}
                  </p>
                </div>
                <span
                  className={
                    account.isActive
                      ? "rounded-full bg-accent px-2 py-0.5 text-[11px] text-primary"
                      : "rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                  }
                >
                  {account.isActive ? "active" : "inactive"}
                </span>
              </div>

              {(() => {
                const balance = balances.get(account.id);
                if (!balance || balance.needsAnchor) {
                  return (
                    <details className="mt-2 text-xs text-muted-foreground">
                      <summary className="cursor-pointer">No balance anchor — add one</summary>
                      <BalanceAnchorForm
                        account={{
                          id: account.id,
                          name: account.name,
                          kind: account.kind,
                          institution: account.institution ?? "",
                          last4: account.last4 ?? "",
                          creditLimit: account.creditLimitPaise
                            ? paiseToInput(account.creditLimitPaise)
                            : "",
                          statementDay: account.statementDay ? String(account.statementDay) : "",
                          paymentDays: account.paymentDays ? String(account.paymentDays) : "",
                        }}
                        defaultDate={anchorDefaultDate}
                      />
                    </details>
                  );
                }
                const amount = balance.balancePaise ?? 0;
                // A reconcile anchors the start of this month and every recorded
                // movement since is applied, so a current-month anchor is today's.
                const asOf =
                  yearMonthInIst(balance.anchorAt ?? now) === currentMonth
                    ? "as of today"
                    : `as of ${balance.anchorAt ? formatDateInIst(balance.anchorAt) : "—"}`;
                return (
                  <p className="mt-2 text-sm">
                    {amount < 0
                      ? `${formatPaise(Math.abs(amount))} owed`
                      : `Balance ${formatPaise(amount)}`}
                    <span className="text-xs text-muted-foreground">
                      {" · "}
                      {asOf}
                      {balance.isStale ? " · stale" : ""}
                    </span>
                  </p>
                );
              })()}

              <ReconcileForm
                accountId={account.id}
                isCard={account.kind === "credit_card"}
                anchorDate={formatDateInIst(anchorInstant)}
              />

              <p className="mt-3 text-lg font-semibold">Spent {formatPaise(account.cycleSpendPaise)}</p>
              <p className="text-xs text-muted-foreground">{account.cycle}</p>

              {account.kind === "credit_card" ? (
                <div className="mt-2 space-y-1.5">
                  {account.creditLimitPaise && account.utilisationBasisPoints !== null ? (
                    <>
                      <p className="text-xs text-muted-foreground">
                        {formatPaise(account.cycleSpendPaise)} of {formatPaise(account.creditLimitPaise)} •{" "}
                        {Math.round(account.utilisationBasisPoints / 100)}%
                      </p>
                      <UtilisationBar
                        basisPoints={account.utilisationBasisPoints}
                        label={`${account.name} utilisation`}
                      />
                    </>
                  ) : (
                    <p className="text-xs text-muted-foreground">No limit set — add one on Accounts.</p>
                  )}
                  {account.isSettled ? (
                    <p className="text-xs text-primary">
                      Paid {formatPaise(account.paidPaise)}
                      {account.paidOn ? ` on ${formatDateInIst(account.paidOn)}` : ""}
                      {account.paidFrom ? ` via ${account.paidFrom}` : ""}
                    </p>
                  ) : due ? (
                    <p className={account.overdueDays ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                      {due}
                    </p>
                  ) : null}
                  {!account.isSettled && account.billPaise > 0 && account.paidPaise > 0 ? (
                    <p className="text-xs text-warning">
                      {formatPaise(account.paidPaise)} of {formatPaise(account.billPaise)} paid — the rest of this
                      statement is still open.
                    </p>
                  ) : null}
                  {account.dueDate && account.billPaise > 0 && !account.isSettled ? (
                    <p className="text-xs text-muted-foreground">
                      Payment due by {formatDateInIst(account.dueDate)}
                    </p>
                  ) : null}
                  {account.hasOpenStatement ? (
                    <p className="text-xs text-muted-foreground">No bill payment recorded for this cycle.</p>
                  ) : null}
                  {account.isSettled && account.cycleStart ? (
                    <form action={clearCardPaymentAction}>
                      <input type="hidden" name="accountId" value={account.id} />
                      <input type="hidden" name="cycleStart" value={account.cycleStart} />
                      <button
                        type="submit"
                        className="text-[11px] text-muted-foreground underline hover:text-foreground"
                      >
                        Clear recorded payment
                      </button>
                    </form>
                  ) : null}
                </div>
              ) : null}

              <div className="mt-3 flex items-center gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link href={`/accounts?edit=${account.id}`}>Edit</Link>
                </Button>
                <form action={toggleAccountAction}>
                  <input type="hidden" name="id" value={account.id} />
                  <input type="hidden" name="active" value={String(account.isActive)} />
                  <Button type="submit" variant="ghost" size="sm">
                    {account.isActive ? "Deactivate" : "Reactivate"}
                  </Button>
                </form>
              </div>
            </div>
          );
        })}
      </div>

      {queue.length > 0 ? (
        <section className="rounded-[var(--radius)] border bg-card p-4">
          <h2 className="text-sm font-medium">Card bill payments to assign</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            These debits went to a card issuer through a payment channel, so they are bill payments, not spending. The
            message names no card. Pick the statement each one settled: it stops counting as spend and the card shows
            as paid. Nothing is guessed for you, because a wrong guess would clear a card that is genuinely unpaid.
          </p>
          <ul className="mt-3 divide-y">
            {queue.map((payment) => (
              <li key={payment.txnId} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{formatPaise(payment.amountPaise)}</p>
                  <p className="text-xs text-muted-foreground">
                    {formatDateInIst(payment.occurredAt)} · {payment.accountName}
                    {payment.accountLast4 ? ` ••${payment.accountLast4}` : ""} ·{" "}
                    {payment.merchantRaw ?? "no merchant"}
                  </p>
                </div>
                <form action={assignCardPaymentAction} className="flex items-center gap-2">
                  <input type="hidden" name="txnId" value={payment.txnId} />
                  <select
                    name="accountId"
                    required
                    defaultValue=""
                    aria-label={`Card that ${formatPaise(payment.amountPaise)} on ${formatDateInIst(payment.occurredAt)} settled`}
                    className={selectClass}
                  >
                    <option value="" disabled>
                      Choose a card
                    </option>
                    {cards.map((card) => (
                      <option key={card.id} value={card.id}>
                        {card.name}
                      </option>
                    ))}
                  </select>
                  <Button type="submit" variant="outline" size="sm">
                    Assign
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="rounded-[var(--radius)] border bg-card p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-sm font-medium">{editing ? `Edit ${editing.name}` : "Add an account"}</h2>
          {editing ? (
            <Link href="/accounts" className="text-xs text-muted-foreground underline">
              Cancel edit
            </Link>
          ) : null}
        </div>
        <AccountForm
          key={editing?.id ?? "new"}
          defaults={
            editing
              ? {
                  id: editing.id,
                  name: editing.name,
                  kind: editing.kind,
                  institution: editing.institution ?? "",
                  last4: editing.last4 ?? "",
                  creditLimit: editing.creditLimitPaise ? paiseToInput(editing.creditLimitPaise) : "",
                  statementDay: editing.statementDay ? String(editing.statementDay) : "",
                  paymentDays: editing.paymentDays ? String(editing.paymentDays) : "",
                }
              : undefined
          }
        />
      </section>
    </div>
  );
}
