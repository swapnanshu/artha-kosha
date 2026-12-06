import { Fragment } from "react";
import Link from "next/link";
import { collections } from "@/lib/firestore/collections";
import { listCategories } from "@/lib/queries/categories";
import { deleteRuleAction } from "@/app/actions/settings";
import { RuleCreateForm, RuleEditForm } from "@/components/settings/rule-forms";
import { Button } from "@/components/ui/button";
import { inputClass, labelClass } from "@/components/settings/fields";
import { formatDateTimeInIst } from "@/lib/dates";
import type { Account, MerchantRule } from "@/lib/types";

const EMPTY =
  "No rules yet. Tick “Always use this category” when you save a transaction and it will appear here.";

/**
 * The list is the newest 200 rules by `lastUsedAt` (one single-field index).
 * Category and account names are joined in memory; `?q=` is a substring filter
 * over those 200 rows, applied here rather than in Firestore.
 */
export async function RulesTab({ q }: { q: string }) {
  const [ruleSnapshot, categories, accountSnapshot] = await Promise.all([
    collections.merchantRules().orderBy("lastUsedAt", "desc").limit(200).get(),
    listCategories(),
    collections.accounts().orderBy("name", "asc").get(),
  ]);

  const rules = ruleSnapshot.docs.map((doc) => ({ id: doc.id, ...(doc.data() as MerchantRule) }));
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

  const needle = q.trim().toLowerCase();
  const visible =
    needle === ""
      ? rules
      : rules.filter(
          (rule) =>
            rule.token.includes(needle) ||
            (categoryName.get(rule.categoryId ?? "") ?? "").toLowerCase().includes(needle),
        );

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">Merchant rules</h2>
        <p className="text-xs text-muted-foreground">
          A rule fixes the category, and optionally the account, for one merchant token. Rules are
          created when you tick <em>Always use this category</em> on a transaction, and they take
          precedence over the keyword table.
        </p>
      </div>

      <div className="rounded-[var(--radius)] border bg-card p-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Teach a merchant
        </h3>
        <div className="mt-2">
          <RuleCreateForm
            categories={categoryOptions}
            accounts={accounts}
            existingKeys={rules.map((rule) => rule.id)}
          />
        </div>
      </div>

      <form method="get" action="/settings" className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="tab" value="rules" />
        <label className={labelClass}>
          Filter by token or category
          <input name="q" defaultValue={q} placeholder="swiggy" className={inputClass} autoComplete="off" />
        </label>
        <Button type="submit" variant="outline">
          Filter
        </Button>
        {q ? (
          <Link href="/settings?tab=rules" className="px-2 text-sm text-muted-foreground underline">
            Clear
          </Link>
        ) : null}
      </form>

      {rules.length === 0 ? (
        <p className="text-sm text-muted-foreground">{EMPTY}</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">No rule matches “{q}”.</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-[var(--radius)] border bg-card">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Token</th>
                  <th className="px-3 py-2 font-medium">Category</th>
                  <th className="px-3 py-2 font-medium">Account</th>
                  <th className="px-3 py-2 font-medium">Auto-apply</th>
                  <th className="px-3 py-2 text-right font-medium">Hits</th>
                  <th className="px-3 py-2 font-medium">Last used</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((rule) => (
                  <Fragment key={rule.id}>
                    <tr className="border-b">
                      <td className="px-3 py-2 font-medium">{rule.token}</td>
                      <td className="px-3 py-2">
                        {rule.categoryId ? (
                          <Link
                            href={`/ledger?categoryId=${encodeURIComponent(rule.categoryId)}`}
                            className="underline decoration-muted-foreground/40 underline-offset-2 hover:text-primary"
                          >
                            {categoryName.get(rule.categoryId) ?? rule.categoryId}
                          </Link>
                        ) : (
                          <span className="text-muted-foreground">Uncategorised</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {rule.accountId ? (accountName.get(rule.accountId) ?? rule.accountId) : "Any"}
                      </td>
                      <td className="px-3 py-2">{rule.autoApply ? "On" : "Off"}</td>
                      <td className="px-3 py-2 text-right">{rule.hitCount}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                        {rule.lastUsedAt ? formatDateTimeInIst(rule.lastUsedAt.toDate()) : "Never used"}
                      </td>
                    </tr>
                    <tr className="border-b bg-muted/30">
                      <td colSpan={6} className="px-3 py-2">
                        <details>
                          <summary className="cursor-pointer text-xs text-muted-foreground">Edit rule</summary>
                          <div className="mt-2">
                            <RuleEditForm
                              rule={{
                                id: rule.id,
                                token: rule.token,
                                categoryId: rule.categoryId,
                                accountId: rule.accountId,
                                autoApply: rule.autoApply,
                              }}
                              categories={categoryOptions}
                              accounts={accounts}
                            />
                          </div>
                        </details>
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs text-danger">Delete rule…</summary>
                          <form action={deleteRuleAction} className="mt-2 flex flex-wrap items-center gap-2">
                            <input type="hidden" name="id" value={rule.id} />
                            <p className="text-xs text-muted-foreground">
                              Delete the rule for <strong>{rule.token}</strong>? Ingest will fall back
                              to the keyword table for this merchant.
                            </p>
                            <Button type="submit" variant="outline" size="sm">
                              Delete rule
                            </Button>
                          </form>
                        </details>
                      </td>
                    </tr>
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">
            Showing {visible.length} of the newest {rules.length} rules. The filter runs in memory over
            the loaded rows, not in Firestore.
          </p>
        </>
      )}
    </section>
  );
}
