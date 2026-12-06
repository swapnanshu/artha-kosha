import Link from "next/link";
import { countTxnsForCategory, listCategories } from "@/lib/queries/categories";
import {
  archiveCategoryAction,
  deleteCategoryAction,
  restoreCategoryAction,
} from "@/app/actions/settings";
import { CategoryCreateForm, CategoryEditForm } from "@/components/settings/category-forms";
import { Button } from "@/components/ui/button";
import { categoryKindLabel } from "@/lib/labels";
import { STRUCTURAL_CATEGORY_IDS } from "@/lib/schemas";

function isStructural(id: string): boolean {
  return (STRUCTURAL_CATEGORY_IDS as readonly string[]).includes(id);
}

/**
 * The ledger count is one `count()` aggregation, run only when `?detail=` names
 * a category; the list itself never queries `txn`.
 */
export async function CategoriesTab({ detail }: { detail: string }) {
  const categories = await listCategories();
  const selected = detail ? categories.find((category) => category.id === detail) : undefined;
  const used = selected ? await countTxnsForCategory(selected.id) : null;

  return (
    <section className="space-y-4">
      <div>
        <h2 className="text-sm font-medium">Categories</h2>
        <p className="text-xs text-muted-foreground">
          A category carries the kind that decides whether an amount counts as spending, income, a
          transfer or an investment. The kind is fixed once the category exists, because the monthly
          totals are built from it. Renaming changes the label everywhere without touching a
          transaction.
        </p>
      </div>

      {detail ? (
        <div className="space-y-2 rounded-[var(--radius)] border bg-card p-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3 className="text-sm font-medium">
              {selected ? selected.name : "Unknown category"}
            </h3>
            <Button asChild variant="outline" size="sm">
              <Link href="/settings?tab=categories">Back to categories</Link>
            </Button>
          </div>
          {!selected || used === null ? (
            <p className="text-sm text-muted-foreground">That category does not exist.</p>
          ) : (
            <div className="space-y-2 text-sm">
              <p className="text-xs text-muted-foreground">
                {categoryKindLabel(selected.kind)} · id <code>{selected.id}</code> · sort order{" "}
                {selected.sortOrder}
                {selected.isArchived ? " · archived" : ""}
              </p>
              <p>
                {used === 0
                  ? "No ledger row currently uses this category."
                  : `${used} ledger row${used === 1 ? "" : "s"} use this category.`}
              </p>
              {isStructural(selected.id) ? (
                <p className="text-xs text-muted-foreground">
                  This is a structural category. It can be renamed and recoloured, but never archived
                  or deleted.
                </p>
              ) : used > 0 ? (
                <p className="text-xs text-muted-foreground">
                  This category cannot be deleted while ledger rows or split lines use it. Archive it
                  instead: archived categories leave the pickers but still render on old rows and
                  still count in the monthly totals.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    Split lines cannot be counted with a query, so deletion is refused if any exist.
                    If this category is still in use, archive it instead.
                  </p>
                  <form action={deleteCategoryAction}>
                    <input type="hidden" name="id" value={selected.id} />
                    <Button type="submit" variant="outline" size="sm">
                      Delete category
                    </Button>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}

      <div className="rounded-[var(--radius)] border bg-card p-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Add a category
        </h3>
        <div className="mt-2">
          <CategoryCreateForm />
        </div>
      </div>

      <div className="divide-y rounded-[var(--radius)] border bg-card">
        {categories.map((category) => (
          <div key={category.id} className="space-y-2 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-medium">
                  <span
                    aria-hidden="true"
                    className="inline-block h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: category.color }}
                  />
                  {category.name}
                  {category.isSystem ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      system
                    </span>
                  ) : null}
                  {category.isArchived ? (
                    <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                      archived
                    </span>
                  ) : null}
                </p>
                <p className="text-xs text-muted-foreground">
                  {categoryKindLabel(category.kind)} · sort order {category.sortOrder} · id{" "}
                  {category.id}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild variant="ghost" size="sm">
                  <Link href={`/settings?tab=categories&detail=${encodeURIComponent(category.id)}`}>
                    Usage &amp; delete
                  </Link>
                </Button>
                {!isStructural(category.id) ? (
                  category.isArchived ? (
                    <form action={restoreCategoryAction}>
                      <input type="hidden" name="id" value={category.id} />
                      <Button type="submit" variant="outline" size="sm">
                        Restore
                      </Button>
                    </form>
                  ) : (
                    <form action={archiveCategoryAction}>
                      <input type="hidden" name="id" value={category.id} />
                      <Button type="submit" variant="outline" size="sm">
                        Archive
                      </Button>
                    </form>
                  )
                ) : null}
              </div>
            </div>

            <details>
              <summary className="cursor-pointer text-xs text-muted-foreground">
                Edit name, colour and order
              </summary>
              <div className="mt-2">
                <CategoryEditForm
                  category={{
                    id: category.id,
                    name: category.name,
                    kind: category.kind,
                    color: category.color,
                    sortOrder: category.sortOrder,
                  }}
                />
              </div>
            </details>
          </div>
        ))}
      </div>

      <p className="text-xs text-muted-foreground">
        Archived categories are hidden from the ledger and quick-add pickers; rows recorded under them
        keep their name and their place in the monthly totals.
      </p>
    </section>
  );
}
