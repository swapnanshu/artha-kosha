import { Timestamp } from "firebase-admin/firestore";
import { collections } from "@/lib/firestore/collections";
import { listCategories } from "@/lib/queries/categories";
import { deleteMandateAction } from "@/app/actions/settings";
import { MandateForm, type MandateDefaults } from "@/components/settings/mandate-form";
import { Button } from "@/components/ui/button";
import { formatDateInIst, formatDateTimeInIst } from "@/lib/dates";
import { formatPaise, paiseToInput } from "@/lib/money";
import { paymentModeLabel } from "@/lib/labels";
import { previewMatches, type PreviewRow, type RecurringRule } from "@/lib/ingest/recurring";
import { recurringDebitInputSchema } from "@/lib/schemas";
import type { Account, RecurringDebit } from "@/lib/types";

function first(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

/** The draft a Preview link carries in the URL. Nothing was written for it. */
function draftFrom(params: Record<string, string | string[] | undefined>) {
  const amount = Number(first(params.amountPaise));
  const parsed = recurringDebitInputSchema.safeParse({
    label: first(params.label),
    categoryId: first(params.categoryId),
    accountId: first(params.accountId) || null,
    direction: first(params.direction) || "debit",
    amountPaise: amount,
    tolerancePercent: Number(first(params.tolerancePercent)),
    dayOfMonth: first(params.dayOfMonth) ? Number(first(params.dayOfMonth)) : null,
    dayTolerance: Number(first(params.dayTolerance)),
    senderPattern: first(params.senderPattern) || null,
    paymentMode: first(params.paymentMode) || null,
  });
  return parsed.success ? parsed.data : null;
}

export async function MandatesTab({
  params,
}: {
  params: Record<string, string | string[] | undefined>;
}) {
  const preview = first(params.preview) === "1";
  const previewError = first(params.previewError);
  const draft = preview ? draftFrom(params) : null;

  const [mandateSnapshot, categories, accountSnapshot, rowsSnapshot] = await Promise.all([
    collections.recurringDebits().orderBy("createdAt", "desc").limit(200).get(),
    listCategories(),
    collections.accounts().orderBy("name", "asc").get(),
    preview
      ? collections
          .txn()
          .where("occurredAt", ">=", Timestamp.fromDate(new Date(Date.now() - 120 * 86_400_000)))
          .orderBy("occurredAt", "desc")
          .limit(500)
          .get()
      : Promise.resolve(null),
  ]);

  const mandates = mandateSnapshot.docs.map((doc) => ({
    id: doc.id,
    ...(doc.data() as RecurringDebit),
  }));
  const accounts = accountSnapshot.docs.map((doc) => ({
    id: doc.id,
    name: (doc.data() as Account).name,
  }));
  const categoryOptions = categories.map((category) => ({
    id: category.id,
    name: category.name,
    kind: category.kind,
  }));
  const categoryName = new Map(categories.map((category) => [category.id, category.name]));
  const accountName = new Map(accounts.map((account) => [account.id, account.name]));

  let matches: PreviewRow[] = [];
  if (draft) {
    const now = Timestamp.now();
    const rule: RecurringRule = {
      ...draft,
      id: first(params.id) || "draft",
      isActive: true,
      hitCount: 0,
      lastMatchedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const rows: PreviewRow[] = (rowsSnapshot?.docs ?? [])
      .map((doc) => ({ id: doc.id, txn: doc.data() }))
      .filter(({ txn }) => !txn.deletedAt)
      .map(({ id, txn }) => ({
        id,
        amountPaise: txn.amountPaise,
        direction: txn.direction,
        paymentMode: txn.paymentMode,
        merchantRaw: txn.merchantRaw,
        occurredAt: txn.occurredAt.toDate(),
        accountId: txn.accountId,
      }));
    matches = previewMatches(rule, rows);
  }

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">Recurring mandates</h2>
        <p className="text-xs text-muted-foreground">
          A mandate is a recurring debit — an insurance premium, a subscription, a NACH pull — that
          the app recognises by amount, day and sender instead of guessing from the merchant name.
        </p>
      </div>

      {previewError ? (
        <p role="alert" className="rounded-md border border-danger/40 px-3 py-2 text-sm text-danger">
          {previewError}
        </p>
      ) : null}

      {preview ? (
        <div className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-medium">
                Preview{draft ? `: ${draft.label}` : ""}
              </h3>
              <p className="text-xs text-muted-foreground">
                The last 120 days of stored rows this mandate would explain. Read-only: nothing is
                saved by a preview.
              </p>
            </div>
            <Button asChild variant="outline" size="sm">
              <a href="/settings?tab=mandates">Back to mandates</a>
            </Button>
          </div>
          {!draft ? (
            <p className="text-sm text-danger">That draft could not be read. Open the form and try again.</p>
          ) : matches.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No stored transaction in the last 120 days matches this shape.
            </p>
          ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Date</th>
                    <th className="px-3 py-2 font-medium">Merchant</th>
                    <th className="px-3 py-2 text-right font-medium">Amount</th>
                    <th className="px-3 py-2 font-medium">Current label</th>
                    <th className="px-3 py-2 font-medium">Proposed label</th>
                  </tr>
                </thead>
                <tbody>
                  {matches.map((row) => (
                    <tr key={row.id} className="border-b last:border-0">
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {formatDateInIst(row.occurredAt)}
                      </td>
                      <td className="px-3 py-2">{row.merchantRaw ?? "—"}</td>
                      <td className="px-3 py-2 text-right">{formatPaise(row.amountPaise)}</td>
                      <td className="px-3 py-2 text-muted-foreground">Current category</td>
                      <td className="px-3 py-2">{categoryName.get(draft.categoryId) ?? draft.categoryId}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      <div className="rounded-[var(--radius)] border bg-card p-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Add a mandate
        </h3>
        <div className="mt-2">
          <MandateForm categories={categoryOptions} accounts={accounts} />
        </div>
      </div>

      {mandates.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No mandates yet. A mandate is one standing debit the app should recognise every month, such
          as a home-loan EMI or an insurance premium.
        </p>
      ) : (
        <div className="space-y-2">
          {mandates.map((mandate) => {
            const defaults: MandateDefaults = {
              id: mandate.id,
              label: mandate.label,
              categoryId: mandate.categoryId,
              accountId: mandate.accountId,
              direction: mandate.direction,
              amount: paiseToInput(mandate.amountPaise),
              tolerancePercent: mandate.tolerancePercent,
              dayOfMonth: mandate.dayOfMonth,
              dayTolerance: mandate.dayTolerance,
              senderPattern: mandate.senderPattern,
              paymentMode: mandate.paymentMode,
            };

            return (
              <div key={mandate.id} className="rounded-[var(--radius)] border bg-card p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-medium">{mandate.label}</p>
                    <p className="text-xs text-muted-foreground">
                      {categoryName.get(mandate.categoryId) ?? mandate.categoryId}
                      {mandate.accountId
                        ? ` · ${accountName.get(mandate.accountId) ?? mandate.accountId}`
                        : " · any account"}
                      {mandate.paymentMode ? ` · ${paymentModeLabel(mandate.paymentMode)}` : ""}
                    </p>
                    <p className="mt-1 text-sm">
                      {formatPaise(mandate.amountPaise)}{" "}
                      <span className="text-xs text-muted-foreground">
                        ±{mandate.tolerancePercent}% ·{" "}
                        {mandate.dayOfMonth
                          ? `day ${mandate.dayOfMonth} ±${mandate.dayTolerance}`
                          : "any day"}
                        {mandate.senderPattern ? ` · ${mandate.senderPattern}` : ""}
                      </span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {mandate.hitCount} hit{mandate.hitCount === 1 ? "" : "s"}
                      {mandate.lastMatchedAt
                        ? ` · last matched ${formatDateTimeInIst(mandate.lastMatchedAt.toDate())}`
                        : " · never matched"}
                    </p>
                  </div>
                  <span
                    className={
                      mandate.isActive
                        ? "rounded-full bg-accent px-2 py-0.5 text-[11px] text-primary"
                        : "rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground"
                    }
                  >
                    {mandate.isActive ? "active" : "inactive"}
                  </span>
                </div>

                <details className="mt-3">
                  <summary className="cursor-pointer text-xs text-muted-foreground">Edit mandate</summary>
                  <div className="mt-2">
                    <MandateForm
                      categories={categoryOptions}
                      accounts={accounts}
                      defaults={defaults}
                    />
                  </div>
                </details>

                <div className="mt-2 flex flex-wrap items-center gap-3">
                  {mandate.isActive ? (
                    <form action={deleteMandateAction}>
                      <input type="hidden" name="id" value={mandate.id} />
                      <input type="hidden" name="intent" value="deactivate" />
                      <Button type="submit" variant="ghost" size="sm">
                        Deactivate
                      </Button>
                    </form>
                  ) : null}
                  <details>
                    <summary className="cursor-pointer text-xs text-danger">Delete mandate…</summary>
                    <form action={deleteMandateAction} className="mt-2 flex flex-wrap items-center gap-2">
                      <input type="hidden" name="id" value={mandate.id} />
                      <input type="hidden" name="intent" value="delete" />
                      <p className="text-xs text-muted-foreground">
                        Delete <strong>{mandate.label}</strong> permanently? Deactivating keeps its
                        history.
                      </p>
                      <Button type="submit" variant="outline" size="sm">
                        Delete mandate
                      </Button>
                    </form>
                  </details>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
